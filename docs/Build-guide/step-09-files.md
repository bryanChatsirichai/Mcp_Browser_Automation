# Step 9: Files: uploads, downloads, PDF

**Goal.** The agent can put the user's files into a page, follow what it downloads and save a page as a PDF, without being able to read or save anything the user did not choose.

**Builds on.** Step 8.

## Built

| Tool                                  | How it works                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `file_upload`                         | The user picks the file in Chrome's file window ([file-upload.md](../Status/How-it-works/file-upload.md)) |
| `check_downloads`, `save_page_as_pdf` | The user chooses where a file goes in "Save as" ([downloads.md](../Status/How-it-works/downloads.md))     |

Both leave files on this computer and give the agent a name or a location, so neither needs the relay. The two parts below are not built.

## A. The relay stores and serves files

**Needed for:** video (step 13), and a client on another machine (step 12). Large binaries sent over the WebSocket would block every other message, and returned inline they would fill the model's context. So the extension uploads them to the relay over plain HTTP, and the tool result carries only a URL.

```text
 extension --PUT /upload/<name>--> relay --> ./files/<id>/<name>
 client    --GET /files/<id>/<name>------------------^
```

**9.1 `PUT /upload/<name>`.**

1. If `Content-Length` exceeds the cap, answer 413 at once. The cap comes from `MAX_UPLOAD_MB`, default 500.
2. Make a directory `./files/<id>/`, where the id is 16 random hex characters.
3. Stream the body into the file through a transform that counts bytes and fails once the count passes the cap. `Content-Length` can be missing or false, so the count is the real limit.
4. On any failure, remove the directory.
5. Answer `{ url: "/files/<id>/<name>", name, size }`.

Also answer `OPTIONS /upload/...` with 204 and CORS headers (any origin; methods `PUT`, `OPTIONS`; headers `authorization`, `content-type`): the extension's `fetch` sends this preflight first. Both routes live inside `route`, so they pass `isLocal`; note that the extension's `Origin` (`chrome-extension://`) is accepted.

**9.2 Safe file names** (`safeName`). URL-decode the raw name, keep only its last path segment, replace every character other than letters, digits, `_`, `.`, `-` and space with `_`, strip leading dots, and fall back to `file` if nothing is left. Example: `..%2F..%2Fx.md` becomes `x.md`.

**9.3 `GET /files/<id>/<name>`.** Require the id to be exactly 16 lower-case hex characters, else 404. Sanitise the name the same way. Stream the file, or 404 if it does not exist. Headers:

| Header                                                                                                    | Why                                                     |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `content-type` from a small table (webm, png, jpg, pdf, json, txt, html), else `application/octet-stream` | No guessing                                             |
| `x-content-type-options: nosniff`                                                                         | The browser must not guess either                       |
| `content-security-policy: sandbox`, for HTML only                                                         | A stored page must not run script on the relay's origin |
| `referrer-policy: no-referrer`                                                                            | The link may carry a token (step 12)                    |

**9.4 Absolute URLs** (`absolutize`). The extension knows only paths like `/files/...`; the client needs a full URL. Compute the request's **public base**: protocol and host from `X-Forwarded-Proto` and `X-Forwarded-Host` if a proxy set them (step 12), else `http` and the `Host` header. Pass it to `buildServer` and on to `runToolCall`, which prefixes every `url` field whose value starts with `/files/`.

**9.5 `upload.ts`.** `uploadFile(name, blob)` sends a `PUT` to the relay's `/upload/` plus the URL-encoded name and returns the relay's JSON answer. Add a helper that turns base64 data and a MIME type into a blob.

With it, `computer` `screenshot` can take `save: true`, which adds the image's `url` to the result.

## B. Uploading a file the user names

The second way to upload. It also needs the user's Allow for every upload: see [file-upload.md](../Status/How-it-works/file-upload.md#8-not-built-the-user-names-the-file).

**9.10 Setting a file input.** `file_upload` takes `tabId`, `ref` and `paths`. Find the file input: the ref's element, a label's control, or the first `input[type=file]` inside it. Set the files with `DOM.setFileInputFiles` on the element from `withRef`. Read back the chosen names and sizes, and warn when a size is 0: the browser accepts a path that does not exist and gives the page an empty file. The description must tell the model never to click the input, which opens a native picker.

**9.11 The path check lives on the relay**, because only code on the machine's file system can resolve symlinks. A fully resolved path is uploadable if, for at least one root:

```text
 roots: ~/Downloads, ~/Desktop, ~/Documents and ./files by default;
        UPLOAD_ROOTS (a path list, separated like PATH) replaces the first three

 base   = the real path of the root                 skip roots that do not exist
 inside = the path of the file relative to base
 below  = inside is not empty, does not start with "..", and is not absolute
 accept if below AND no segment of inside starts with "."
```

The last rule keeps `.env`, `.git` and `.ssh` out of reach even under an allowed root.

**9.12 Checking every upload before it reaches the browser.** In `runToolCall`, before `sendCall`, check every `file_upload` call. Each step of a `browser_batch` also goes through `runToolCall` (step 8), so batch steps are checked the same way. For every `file_upload` call:

1. Resolve each path to its real path. A path that does not exist: refuse with `BLOCKED`.
2. Check it with 9.11. Not uploadable: `BLOCKED`, naming the roots and saying the user can change them with `UPLOAD_ROOTS`.
3. **Replace** the path in the arguments with the resolved real path. The browser then reads the file that was checked, not a link that could be repointed between check and use.

**9.13 Tests** (`paths.test.ts`, in a temporary directory): a file under a root passes; the root itself does not; `..` escapes fail; a dot-file and a file in a dot-folder fail; a symlink inside the root pointing outside fails once resolved. `safeName`: directories, odd characters and leading dots are stripped.

## Interfaces

| Name           | Where                                 | Takes → returns                                           |
| -------------- | ------------------------------------- | --------------------------------------------------------- |
| `safeName`     | `relay/relay-lib.ts`                  | raw name → file name                                      |
| `isUploadable` | `relay/relay-lib.ts`                  | real path, roots → boolean (async)                        |
| `absolutize`   | `relay/relay-lib.ts`                  | value, base → the value with `/files/` URLs made absolute |
| `uploadFile`   | `extension/src/tools/files/upload.ts` | name, blob → `{ url, name, size }`                        |

## Done when

- `[auto]` `npm run check` and `npm test` pass (path tests included).
- `[auto]` This stores the file as `x.md` inside `./files/<id>/` and returns its URL; fetching that URL returns the content:

  ```sh
  curl -X PUT --data-binary @README.md http://127.0.0.1:8787/upload/..%2F..%2Fx.md
  ```

- `[auto]` `GET /files/nothex/x` and `GET /files/<valid id>/missing` return 404.
- `[auto]` An uploaded `.html` file is served with `content-security-policy: sandbox`.
- `[browser]` `file_upload` with a file in `~/Documents` attaches it and reports its name and size.
- `[browser]` `file_upload` with `~/.ssh/id_rsa`, with a `.env` under `~/Documents`, and with a symlink in `~/Documents` pointing at either, are all refused with a message naming the roots.

## Pitfalls

- **Check the resolved path and pass on the resolved path.** Checking a symlink and then handing the symlink to the browser leaves a gap between check and use.
- **Trusting `Content-Length`** lets a client write past the cap.
- **Nothing here deletes `./files`.** Step 14 adds cleanup.

## Carry forward

- `PUT /upload` and `uploadFile` are how step 13 delivers video.
- With part A, `buildServer` and `runToolCall` take the request's public base.
