// The page side of form_input. page.ts sends setFieldValue's source (SET_FORM_VALUE) and calls it
// with `this` as the field, in the page's main world, where the field's element handle lives.
//
// Like every file in injected/: the function must use nothing from outside itself, not even a
// constant from this file, as only its source reaches the page; types are fine, since the
// compiler removes them. No chrome calls, so the tests can load this file.

/** The field's value afterwards, or an error code with a message that follows the ref. */
export type FieldOutcome =
  { value: unknown } | { error: string; message: string };

/**
 * Sets the field `this` to `value` as a user's change would: a select's option (by value, else by
 * visible text), a checkbox or radio (true or false), or a date, time or range input's text.
 * Fires input and change. Returns WRONG_ELEMENT for any other element, or a disabled or
 * read-only one; NO_OPTION when no option matches, listing the options; BAD_VALUE when the value
 * does not fit the field.
 */
export function setFieldValue(this: Element, value: unknown): FieldOutcome {
  // One element, seen as whichever kind its tag says. Tags are checked rather than instanceof,
  // which the page can break by replacing the constructors.
  const input = this as HTMLInputElement;
  const select = this as HTMLSelectElement;
  const type =
    this.tagName === "SELECT"
      ? "select"
      : this.tagName === "INPUT"
        ? input.type
        : "";
  const formats: Record<string, string> = {
    date: "YYYY-MM-DD",
    time: "HH:MM",
    "datetime-local": "YYYY-MM-DDTHH:MM",
    month: "YYYY-MM",
    week: "YYYY-Www",
    range: `a number from ${input.min || 0} to ${input.max || 100} in steps of ${input.step || 1}`,
  };
  if (
    type !== "select" &&
    type !== "checkbox" &&
    type !== "radio" &&
    !(type in formats)
  ) {
    const kind = (this as { type?: unknown }).type;
    const what = this.tagName.toLowerCase() + (kind ? ` type="${kind}"` : "");
    return {
      error: "WRONG_ELEMENT",
      message:
        `is a <${what}>, not a select, checkbox, radio, date, time or range input. ` +
        "Use computer type_text for text boxes and computer left_click for other controls.",
    };
  }
  if (input.disabled || input.readOnly) {
    return {
      error: "WRONG_ELEMENT",
      message: "is disabled or read-only, so its value cannot be changed.",
    };
  }

  if (type === "checkbox" || type === "radio") {
    if (typeof value !== "boolean") {
      return {
        error: "BAD_VALUE",
        message: `is a ${type}: value must be true or false.`,
      };
    }
    if (type === "radio" && !value) {
      return {
        error: "BAD_VALUE",
        message:
          "is a radio button, which cannot be unticked: set another one in its group to true.",
      };
    }
    // click() fires click, input and change as a user's click does; React listens to click on these.
    if (input.checked !== value) input.click();
    // A page handler can cancel the click, which leaves the box as it was.
    if (input.checked !== value) {
      return {
        error: "WRONG_ELEMENT",
        message:
          "did not change: the page blocked the click. Try computer left_click on it.",
      };
    }
    return { value: input.checked };
  }

  if (type === "select") {
    const wanted = Array.isArray(value) ? value.map(String) : [String(value)];
    if (wanted.length !== 1 && !select.multiple) {
      return {
        error: "BAD_VALUE",
        message: "is a single-choice select: give one option, not an array.",
      };
    }
    const options = [...select.options].filter((option) => !option.disabled);
    const picked: HTMLOptionElement[] = [];
    for (const want of wanted) {
      const option =
        options.find((o) => o.value === want) ??
        options.find((o) => o.text.trim() === want);
      if (!option) {
        const list = options.map(
          (o) =>
            JSON.stringify(o.value) +
            (o.value === o.text.trim() ? "" : ` (${o.text.trim()})`),
        );
        return {
          error: "NO_OPTION",
          message: `has no option ${JSON.stringify(want)}. Its options: ${list.join(", ")}.`,
        };
      }
      picked.push(option);
    }
    for (const option of select.options)
      option.selected = picked.includes(option);
  } else {
    // Frameworks such as React wrap the element's own value setter to track changes, so an
    // input event after it is ignored. The prototype's setter goes around that wrapper.
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    const before = input.value;
    setValue.call(input, String(value));
    // The browser empties or rounds a value that does not fit the field, without an error.
    // A range also rewrites numbers ("5.0" becomes "5"), so compare those as numbers.
    // An empty value is refused first: Number("") is 0, which could equal the default.
    const kept =
      type === "range"
        ? String(value).trim() !== "" && Number(input.value) === Number(value)
        : input.value === String(value);
    if (!kept) {
      setValue.call(input, before);
      return {
        error: "BAD_VALUE",
        message: `is a ${type} input and does not accept ${JSON.stringify(String(value))}. Give ${formats[type]}.`,
      };
    }
  }
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return {
    value:
      type === "select" && select.multiple
        ? [...select.selectedOptions].map((option) => option.value)
        : input.value,
  };
}

/** setFieldValue's source, as sent to the page. */
export const SET_FORM_VALUE = setFieldValue.toString();
