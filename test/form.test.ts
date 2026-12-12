import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { SET_FORM_VALUE } from "../extension/dist/tools/page/injected/form.js";
import type { FieldOutcome } from "../extension/dist/tools/page/injected/form.js";

/**
 * SET_FORM_VALUE's source run in a bare VM context against a fake field, as the extension sends
 * only the source: a function that used anything from outside itself would fail here.
 * Date, time and range inputs use the browser's own value setter, so they are checked in a
 * browser instead, on test_form.html.
 */
function setField(field: object, value: unknown): FieldOutcome {
  const context = vm.createContext({
    Event: class {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
  });
  const setFieldValue = vm.runInContext(`(${SET_FORM_VALUE})`, context) as (
    this: object,
    value: unknown,
  ) => FieldOutcome;
  // A copy made here: objects from the VM have its own prototypes, which deepEqual rejects.
  return JSON.parse(JSON.stringify(setFieldValue.call(field, value)));
}

/** Records the events dispatched on a fake field. */
function events() {
  return {
    fired: [] as string[],
    dispatchEvent(event: { type: string }) {
      this.fired.push(event.type);
      return true;
    },
  };
}

function checkbox(
  type: "checkbox" | "radio",
  checked: boolean,
  clickWorks = true,
) {
  return {
    tagName: "INPUT",
    type,
    checked,
    click() {
      if (clickWorks) this.checked = !this.checked;
    },
  };
}

function select(options: Array<[string, string]>, multiple = false) {
  const list = options.map(([value, text]) => ({
    value,
    text,
    disabled: false,
    selected: false,
  }));
  return {
    ...events(),
    tagName: "SELECT",
    multiple,
    options: list,
    get selectedOptions() {
      return list.filter((option) => option.selected);
    },
    get value() {
      return list.find((option) => option.selected)?.value ?? "";
    },
  };
}

test("form: a checkbox is set by clicking it, only when it differs", () => {
  const box = checkbox("checkbox", false);
  assert.deepEqual(setField(box, true), { value: true });
  assert.deepEqual(setField(box, true), { value: true });
  assert.equal(box.checked, true);
});

test("form: a page that cancels the click is reported", () => {
  const outcome = setField(checkbox("checkbox", false, false), true);
  assert.equal((outcome as { error: string }).error, "WRONG_ELEMENT");
});

test("form: a radio cannot be unticked, and a checkbox needs true or false", () => {
  assert.equal(
    (setField(checkbox("radio", true), false) as { error: string }).error,
    "BAD_VALUE",
  );
  assert.equal(
    (setField(checkbox("checkbox", false), "yes") as { error: string }).error,
    "BAD_VALUE",
  );
});

test("form: a select option is picked by value, else by text, and input and change fire", () => {
  const field = select([
    ["jp", "Japan"],
    ["us", "United States"],
  ]);
  assert.deepEqual(setField(field, "Japan"), { value: "jp" });
  assert.deepEqual(field.fired, ["input", "change"]);
  assert.deepEqual(setField(field, "us"), { value: "us" });
});

test("form: no matching option lists the options", () => {
  const field = select([
    ["jp", "Japan"],
    ["fr", "fr"],
  ]);
  assert.deepEqual(setField(field, "Germany"), {
    error: "NO_OPTION",
    message: 'has no option "Germany". Its options: "jp" (Japan), "fr".',
  });
});

test("form: a multi-select takes an array, a single-choice select refuses one", () => {
  const options: Array<[string, string]> = [
    ["jp", "Japan"],
    ["us", "United States"],
  ];
  assert.deepEqual(setField(select(options, true), ["jp", "us"]), {
    value: ["jp", "us"],
  });
  assert.equal(
    (setField(select(options), ["jp", "us"]) as { error: string }).error,
    "BAD_VALUE",
  );
});

test("form: any other element is WRONG_ELEMENT, naming its tag and type", () => {
  assert.deepEqual(setField({ tagName: "INPUT", type: "text" }, "x"), {
    error: "WRONG_ELEMENT",
    message:
      'is a <input type="text">, not a select, checkbox, radio, date, time or range input. ' +
      "Use computer type_text for text boxes and computer left_click for other controls.",
  });
  const div = setField({ tagName: "DIV" }, "x") as { message: string };
  assert.match(div.message, /^is a <div>,/);
});

test("form: a disabled field is refused", () => {
  const box = { ...checkbox("checkbox", false), disabled: true };
  assert.equal(
    (setField(box, true) as { error: string }).error,
    "WRONG_ELEMENT",
  );
});
