# Planned

Designs for what is not built yet. Each says what to build, why that way, and how to check it. Everything already built is in [Architecture](../Architecture/README.md) and [Status](../Status/README.md).

| Design                       | What it adds                                                                  | Needs |
| ---------------------------- | ----------------------------------------------------------------------------- | ----- |
| [overlay.md](overlay.md)     | Showing on the page which tab the agent drives and where it clicks            |       |
| [hardening.md](hardening.md) | Open policy decisions, one version number, and the checklist before a release |       |

Small additions to existing tools are in the [tool roadmap](../Status/tool-roadmap.md#planned).

`[auto]` checks run from a shell. `[browser]` checks need a person, or an agent that can drive a browser.

## Rules for any change

1. `npm run check`, `npm test` and `npm run format:check -- .` pass.
2. Never weaken a check to make a test pass.
3. New logic that needs no `chrome` goes in a file of its own, with a test.
4. Every error says what happened and what the model should do next.
5. No tool returns unlimited text.
6. Say which checks were run, and which were not.

How to add a tool is in [Architecture](../Architecture/04-extension.md#adding-a-tool). When something here is built, move what is still useful to `Status/How-it-works` and delete the design.
