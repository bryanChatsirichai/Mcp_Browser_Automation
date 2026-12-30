# Working in a tab nobody can see: how it works

The agent usually works in a tab that is behind another one, or in a covered or minimised window. Chrome hardly draws such a tab. This page says what went wrong because of that, and how clicks and screenshots work there now.

Code: `whileDrawing` in [cdp.ts](../../../extension/src/cdp/cdp.ts), `moveOnto` in [refs.ts](../../../extension/src/tools/page/refs.ts), and the time limit in [screenshot.ts](../../../extension/src/tools/page/screenshot.ts). Tests: [background-tab.test.ts](../../../test/background-tab.test.ts).

## 1. The problem

To save power, Chrome draws a tab that nobody can see about once a second, or not at all. The page still runs, so reading it works. What waits for a drawing does not:

- **A click could press the wrong thing.** GitHub places its "Code" menu, then moves it 293 px to the left when it is next drawn. The tool measured "Download ZIP", moved the mouse, which made Chrome draw, and pressed where the link had been. That opened "Security policy", and the result looked like a success.
- **A screenshot could wait for ever,** and hold up every later call for up to 2 minutes.
- **Clicks were slow,** because Chrome answers a mouse event when it draws.

## 2. The fix

1. **Keep the tab drawing.** `runTool` runs each tool inside `whileDrawing`, which asks Chrome to record the tab (`Page.startScreencast`) as pictures of at most 32×32 pixels. To make them, Chrome has to draw the tab. The extension acknowledges each picture and throws it away; none is stored or sent to the relay. The recording ends 10 s after the last call.
2. **Measure again before pressing.** After the mouse has moved, a click by ref measures the element again and follows it until it stays in place, for at most 1.5 s. This is for an element that moves _because_ of the mouse, which drawing alone does not solve.
3. **Limit a screenshot to 10 s.** It then fails with `TIMEOUT`, and the next call can run.

## 3. Before and after

In a separate Chrome 159 on Windows, on 2026-12-27, in a tab that is not in front:

|                               | Before               | After                  |
| ----------------------------- | -------------------- | ---------------------- |
| GitHub "Download ZIP"         | 0 of 6               | 6 of 6                 |
| Screenshots, window visible   | 7 of 10, about 0.9 s | 24 of 24, about 0.04 s |
| Screenshots, window minimised | Up to 7 s            | 24 of 24, about 0.04 s |
| A click on a plain button     | Up to 1.2 s          | 0.25 s                 |

In a tab in front, "Download ZIP" worked before too. In the user's own Chrome afterwards: an item in the same menu 6 of 6, and screenshots 14 of 14.

## 4. Other ways, and why not

| Way                                                                      | Why not                                                                                               |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Record only during each call                                             | 6 of 86 screenshots still hung: a recording started right after a stop sometimes has no effect        |
| Record all the time                                                      | Never failed, but an animated page costs about 20% of one CPU core, also while the agent does nothing |
| Bring the tab to the front                                               | Interrupts the user                                                                                   |
| Chrome's start-up settings against this power saving, as Playwright uses | The user's Chrome is already running                                                                  |
| Wait until the element stays still for two drawings, as Playwright does  | Solved GitHub, but not an element that moves because of the mouse                                     |
| Playwright's check of what the mouse presses, at the moment it does      | Safest, but far more code inside the page. The next step if wrong clicks still happen                 |

## 5. Limits

- **Something on top of the element,** such as a cookie banner or a fixed header, still gets the click.
- **Clicks by coordinate** do not follow a moving element: nothing says which one was meant.
- **An animated page** costs about 20% of one CPU core while the agent works in it, and about 1% once the recording has ended.
- **Not checked:** macOS, Linux and battery use.
