"""Tests for recursive subclass discovery in the schema export."""

from __future__ import annotations

import gc
from typing import Any, cast

from foliplus import BaseControl, ScaleControl
from foliplus._config_schema import derive_schema
from foliplus._config_schema.export import all_subclasses, derived_control_schemas

from .helper import make_indirect_control


class TestAllSubclasses:
    """The recursive walk replaces a direct ``__subclasses__()`` read."""

    def test_reaches_a_grandchild_the_direct_walk_misses(self) -> None:
        class Root: ...

        class Child(Root): ...

        class Grandchild(Child): ...

        assert Root.__subclasses__() == [Child]
        assert all_subclasses(Root) == [Child, Grandchild]

    def test_diamond_yields_each_class_once(self) -> None:
        class Root: ...

        class Left(Root): ...

        class Right(Root): ...

        class Leaf(Left, Right): ...

        found = all_subclasses(Root)
        assert found.count(Leaf) == 1
        assert set(found) == {Left, Right, Leaf}

    def test_discovery_order_is_stable(self) -> None:
        class Root: ...

        class First(Root): ...

        class Second(Root): ...

        class FirstChild(First): ...

        # Breadth-first over __subclasses__ order: direct children first,
        # then their children (siblings before grandchildren).
        assert all_subclasses(Root) == [First, Second, FirstChild]

    def test_root_is_not_included(self) -> None:
        class Root: ...

        class Child(Root): ...

        assert Root not in all_subclasses(Root)

    def test_root_without_children_is_empty(self) -> None:
        class Lonely: ...

        assert all_subclasses(Lonely) == []


class TestDerivedControlSchemas:
    """The dump walks indirectly but still exports only foliplus modules."""

    def test_indirect_subclass_is_exported(self) -> None:
        class FakeBase: ...

        class Direct(FakeBase):
            def __init__(self, *, value: int = 1) -> None: ...

        class Indirect(Direct):
            def __init__(self, *, value: int = 2) -> None: ...

        Direct.__module__ = "foliplus.control._fake_direct"
        Indirect.__module__ = "foliplus.control._fake_indirect"

        # The old one-level walk saw only the direct child.
        assert FakeBase.__subclasses__() == [Direct]
        names = [name for name, _ in derived_control_schemas(cast(Any, FakeBase))]
        assert names == ["Direct", "Indirect"]
        assert derive_schema(Indirect)["value"].default == 2

    def test_non_foliplus_module_is_filtered(self) -> None:
        class FakeBase: ...

        class Shipped(FakeBase):
            def __init__(self, *, value: int = 1) -> None: ...

        class External(FakeBase):
            def __init__(self, *, value: int = 2) -> None: ...

        Shipped.__module__ = "foliplus.control._fake_shipped"
        External.__module__ = "some_plugin.control"

        names = [name for name, _ in derived_control_schemas(cast(Any, FakeBase))]
        assert names == ["Shipped"]

    def test_shipped_controls_are_each_listed_once(self) -> None:
        names = [name for name, _ in derived_control_schemas(BaseControl)]
        assert names == sorted(set(names))
        assert "ScaleControl" in names


class TestIndirectControlEndToEnd:
    """A real control subclass reaches the dump with its own derived fields."""

    def test_indirect_control_is_exported_with_its_fields(self) -> None:
        cls = make_indirect_control(ScaleControl)
        try:
            # __init_subclass__ derives the tuple for indirect controls too.
            assert cls._config_fields == ("is_zoom_shown", "indirect_probe")
            schemas = dict(derived_control_schemas(BaseControl))
            assert list(schemas["IndirectProbeControl"]) == [
                "is_zoom_shown",
                "indirect_probe",
            ]
        finally:
            del cls
            # A class references itself through ``__mro__``, so refcounting
            # alone cannot free it; collect before asserting it is gone.
            gc.collect()
        # The probe is only weakly held by its parent's subclass list: dropping
        # the test's reference removes it, so no later test sees a 9th control.
        assert "IndirectProbeControl" not in {
            c.__name__ for c in all_subclasses(BaseControl)
        }
