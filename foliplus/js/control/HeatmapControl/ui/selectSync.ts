// control/HeatmapControl/ui/selectSync — programmatic select writes that also refresh the bridged dropdown.
import * as CONST from "../const.js";
import { type HeatmapControlUI } from "./type.js";
import { dropdownOf } from "#ui/index.js";

const syncSelect = (ctrl: HeatmapControlUI, el: HTMLSelectElement, value: string) => {
  el.value = value;
  el.classList.toggle(CONST.CLASSES.CLASS_PLACEHOLDER, !value);
  // A property write fires no change event: the dropdown's closed trigger has
  // to be re-read here, which is also why every programmatic value write in
  // this module goes through syncSelect.
  dropdownOf(el)?.refresh();
};

export { syncSelect };
