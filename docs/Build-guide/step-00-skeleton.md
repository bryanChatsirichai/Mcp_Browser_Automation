# Step 0: Project skeleton

**Goal.** An empty relay that runs, an empty extension that loads, and three commands that pass: check, build and test.

**Builds on.** Nothing.

## Files

```text
package.json   tsconfig.json   .prettierrc.json   .gitignore
relay/relay.ts                 prints one line and exits
test/smoke.test.ts             one passing test (delete it once real tests exist)
extension/manifest.json
extension/tsconfig.json
extension/src/background.ts    logs one line
```

## Sub-tasks

**0.1 `package.json`.**

| Field          | Value     | Why                                                             |
| -------------- | --------- | --------------------------------------------------------------- |
| `type`         | `module`  | The relay and tests use ES modules                              |
| `private`      | `true`    | Prevents an accidental `npm publish`                            |
| `engines.node` | `>=22.18` | The first Node line that strips TypeScript types without a flag |

Scripts:

| Script         | Runs                                               | Purpose                                                                     |
| -------------- | -------------------------------------------------- | --------------------------------------------------------------------------- |
| `relay`        | `node relay/relay.ts`                              | Start the server                                                            |
| `build`        | `tsc -p extension` (step 2 adds `node stamp.ts`)   | Emit the extension's JavaScript into `extension/dist/`                      |
| `check`        | `tsc -p extension && tsc -p .`                     | Type-check both halves                                                      |
| `test`         | `tsc -p extension && node --test "test/*.test.ts"` | Tests of extension logic import the compiled files, so the build runs first |
| `format`       | `prettier --write`                                 | Format the files given after `--`                                           |
| `format:check` | `prettier --check`                                 | Report files that are not formatted                                         |

Dependencies:

- **Runtime:** `@modelcontextprotocol/server` and `@modelcontextprotocol/node` (the MCP server and its Node HTTP transport), `ws` (WebSocket server) and `zod` (schemas and validation).
- **Development:** `typescript`, `@types/node`, `@types/ws`, `@types/chrome`, `devtools-protocol` (types for every CDP command and event) and `prettier` (pinned to an exact version, so formatting does not change on an update).

**0.2 Root `tsconfig.json`** for the Node side. Node runs the `.ts` files itself, so this project only type-checks.

| Flag                            | Value      | Why                                                                                   |
| ------------------------------- | ---------- | ------------------------------------------------------------------------------------- |
| `noEmit`                        | true       | Nothing is compiled                                                                   |
| `allowImportingTsExtensions`    | true       | Imports are written with the `.ts` ending, as Node requires                           |
| `erasableSyntaxOnly`            | true       | Rejects syntax Node cannot strip: enums, namespaces, constructor parameter properties |
| `verbatimModuleSyntax`          | true       | Type-only imports must say so, and are removed entirely                               |
| `module` and `moduleResolution` | `NodeNext` | Node's real resolution rules                                                          |
| `types`                         | `node`     |                                                                                       |
| `strict`                        | true       |                                                                                       |

`include`: root `*.ts` files (for `stamp.ts`), `relay` and `test`.

**0.3 `extension/tsconfig.json`** for the browser side. This one emits JavaScript.

| Flag                                                   | Value                           |
| ------------------------------------------------------ | ------------------------------- |
| `module` / `moduleResolution`                          | `ES2022` / `Bundler`            |
| `lib`                                                  | `ES2023`, `DOM`, `DOM.Iterable` |
| `types`                                                | `chrome`                        |
| `rootDir` / `outDir`                                   | `src` / `dist`                  |
| `erasableSyntaxOnly`, `verbatimModuleSyntax`, `strict` | true                            |

The erasable-syntax rule applies here too, because the relay imports one extension file (`shared/protocol.ts`) directly from step 2.

**0.4 `extension/manifest.json`.** Manifest V3:

- `manifest_version` 3, a `name`, a `version`, and `minimum_chrome_version` `125`.
- `permissions`: `storage` and `alarms` for now; later steps add theirs.
- `background`: a service worker at `dist/background.js` with `type` `module`, so it can use `import`.

**0.5 Formatting.** `.prettierrc.json` sets only `"endOfLine": "auto"`, so files checked out with Windows line endings are not all reported as unformatted. Everything else stays at Prettier's defaults.

**0.6 Placeholders.** `relay/relay.ts` logs "relay placeholder". `background.ts` logs "worker started". `test/smoke.test.ts` asserts that one plus one is two, using `node:test` and `node:assert/strict`.

**0.7 `.gitignore`**: `node_modules/`, `extension/dist/`, `.env`, and `files/` (the relay's file store, from step 9).

## Done when

- `[auto]` `npm run check` exits 0.
- `[auto]` `npm run build` creates `extension/dist/background.js`.
- `[auto]` `npm test` reports 1 passing test.
- `[auto]` `npm run relay` prints the placeholder line.
- `[browser]` `chrome://extensions` › Developer mode › Load unpacked › `extension/` loads with no error, and "service worker" › Inspect shows "worker started".

## Pitfalls

- **Imports inside `extension/src` must end in `.js`**, though the files end in `.ts`. The compiler does not rewrite import paths, and Chrome loads the output as native modules with no bundler.
- **Tests import extension code from `extension/dist/`**, not `src/`: once those files import each other with `.js` endings, Node would look for a `.js` file beside the source. That is why `test` builds first.
- **A test can only import extension modules that never touch `chrome`.** There is no `chrome` global under Node, and a module that registers a listener when it loads throws on import.
- An old default `node` on the PATH fails with confusing errors. Check `node --version` first.

## Carry forward

- `npm run check` and `npm test` are the gate for every later step.
- The extension has no runtime dependencies and no bundler. Type-only imports from `devtools-protocol` are fine, because they are erased.
