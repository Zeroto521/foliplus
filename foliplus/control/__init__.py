"""Control plugins.

One module or package per control (``foliplus/control/<Name>.py`` or
``foliplus/control/<Name>/``); every control derives from
:class:`foliplus.BaseControl`. The public classes are re-exported from the
top-level ``foliplus`` package, so import them from there.

Form criterion: a single-responsibility lightweight control stays one
``<Name>Control.py`` module; a control with several responsibilities becomes a
``<Name>Control/`` package holding the public control module plus private
``_*.py`` modules. Promote a single file to a package once it grows a second
private module or shared internal state, so the two forms do not drift by
preference.
"""
