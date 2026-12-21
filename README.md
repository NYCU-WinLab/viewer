```
██╗   ██╗██╗███████╗██╗    ██╗███████╗██████╗
██║   ██║██║██╔════╝██║    ██║██╔════╝██╔══██╗
██║   ██║██║█████╗  ██║ █╗ ██║█████╗  ██████╔╝
╚██╗ ██╔╝██║██╔══╝  ██║███╗██║██╔══╝  ██╔══██╗
 ╚████╔╝ ██║███████╗╚███╔███╔╝███████╗██║  ██║
  ╚═══╝  ╚═╝╚══════╝ ╚══╝╚══╝ ╚══════╝╚═╝  ╚═╝
```

# WinLab Viewer

> Read lab documents together: PDF, Word and PowerPoint in one reader, Excel and CSV as sheets, marks and sticky-note comments that update live, and every action also an MCP tool.

`nextjs` `postgres` `nextcloud` `pdfjs` `docker` `mcp`

[![CI](https://github.com/NYCU-WinLab/viewer/actions/workflows/ci.yml/badge.svg)](https://github.com/NYCU-WinLab/viewer/actions) &nbsp;[![Image](https://img.shields.io/badge/image-ghcr.io%2Fnycu--winlab%2Fviewer-111111)](https://github.com/NYCU-WinLab/viewer/pkgs/container/viewer) &nbsp;[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](#license)

WinLab members upload a paper draft, a report or a deck, share it with the people who should read it, and mark it up together. Each mark carries a sticky note: a thread of comments with names and times, where edited comments keep their earlier wording.

```
> "What is still open on the proposal?"
  ⚡ list_annotations { "id": "01e3…", "version": 2 }
✓ [{ "tool": "box", "page": 1, "author": "alice", "resolvedAt": null, "comments": [{ "body": "這段要改寫" }] }]
```

## What it does

- **Lists your documents**: your own and the ones shared with you, with how many marks are still open.
- **Reads PDF, Word and PowerPoint**: docx and pptx turn into PDF at upload, with stand-in fonts at the same widths (Calibri, Times New Roman, Arial, DFKai-SB).
- **Shows Excel and CSV as sheets**: one tab per sheet, frozen rows and columns, merged cells, the file's column widths and number and date formats, formulas as their stored value. A 100,000-row sheet scrolls smoothly, since only the cells in view are drawn. View only; up to 20 MB, 200,000 rows and 4,000,000 cells. A CSV may be UTF-8 or Big5.
- **Imports from arXiv**: type a paper's id or link instead of uploading a file.
- **Reads a paper as an article**: the lab's OCR turns the PDF into one column of text with an outline of its sections; each figure and table shows below every paragraph that mentions it, and citations and mentions open a card on hover. Words of the article, in English or in Chinese, take a highlight with a sticky note, like a PDF page.
- **Marks with 3 tools**: a highlighter on text, a box over any area (a figure, a table, a slide object) and a pen.
- **Translates what you select**: a small button where the selection ends asks Claude, with the paragraph as context. A word comes with its part of speech, pronunciation and examples, a phrase with its use, a sentence with a note on its paragraph.
- **Keeps a sticky note on every mark**: comments with author and time, edit history, and a button that marks it resolved.
- **Keeps versions**: upload a new file to the same document; every version stays readable with its own marks.
- **Shares per member**: view, comment or edit.
- **Updates live**: a mark or comment from anyone shows on every open page.
- **Serves MCP** at `/mcp`, with Keycloak as the OAuth 2.1 authorization server.

## Deploy

With Docker Compose, on any machine with Docker:

```sh
curl -fsSLO https://raw.githubusercontent.com/NYCU-WinLab/viewer/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/NYCU-WinLab/viewer/main/.env.example
# set POSTGRES_PASSWORD, BETTER_AUTH_*, KEYCLOAK_* and NEXTCLOUD_* in .env
docker compose up -d
```

This starts Postgres and the convert service, runs the migrations once, then serves the viewer from `ghcr.io/nycu-winlab/viewer` on `127.0.0.1:3000`.

> [!IMPORTANT]
> Put a reverse proxy with TLS in front, at the host in `BETTER_AUTH_URL`, and let it pass request bodies of 100 MB. MCP clients only accept an HTTPS resource, and the Keycloak redirect URI must match it.

viewer.winlab.tw deploys on every push to `main`. The release workflow retags the images ci built, then sends a Carrel app release (`winfra/viewer`). On the machine, carrel-deployd runs [deploy/carrel-start.sh](deploy/carrel-start.sh): it sets `VIEWER_VERSION` in `/opt/viewer/.env` and waits until web is healthy. A failed health check rolls back to the previous release.

## Use

1. In your Keycloak realm, create a confidential OpenID Connect client with the redirect URI `<BETTER_AUTH_URL>/api/auth/callback/keycloak`, and put its ID and secret in `.env`. Give its service account `view-users`, so sharing can list lab members and `/mcp` can check that a member still exists.
2. In Nextcloud, create an app password for the account that holds the files, create the folder `NEXTCLOUD_ROOT` in it, and put both in `.env`.
3. Optional: to let members import from their own Nextcloud, create an OAuth 2 client there with the redirect URI `<BETTER_AUTH_URL>/nextcloud/callback` and put it in `.env`. To add "Open in Viewer" (在 Viewer 打開) to the Nextcloud file menu, build and install the app in [nextcloud/](nextcloud/) (`npm ci && npm run build`, then `./install.sh`).
4. Optional: to let members open files from the lab cloud (portal.winlab.tw/cloud), register an application on the portal's `/developers` page with the redirect URI `<BETTER_AUTH_URL>/cloud/callback`, ask for the lab cloud (`cloud`) scope, and put its client ID in `CLOUD_CLIENT_ID` once a portal admin approves it. A confidential application also needs `CLOUD_CLIENT_SECRET`.
5. Open `BETTER_AUTH_URL`, sign in and press Upload in the top right.
6. For MCP, create a public OpenID Connect client in the same realm (`viewer-mcp`): standard flow with PKCE S256, the redirect URI `http://localhost:3118/callback`, and an audience mapper that adds `<BETTER_AUTH_URL>/mcp` to the access token. [NYCU-WinLab/pki](https://github.com/NYCU-WinLab/pki) `keycloak/apply-mcp-client.sh` does this from a JSON file.
7. Sign in on the website once, so your account exists here. Then add the MCP server to a client, for example `claude mcp add --transport http viewer <BETTER_AUTH_URL>/mcp --client-id viewer-mcp --callback-port 3118`, and ask it to call `whoami`.

## Configure

Set these in `.env`; [.env.example](.env.example) documents every one.

| Key                                                          | What it sets                                                                                                                 | Default                           |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `POSTGRES_PASSWORD`                                          | The database password, used by every service                                                                                 | required                          |
| `BETTER_AUTH_URL`                                            | The public URL; the MCP resource is `<url>/mcp`                                                                              | required                          |
| `BETTER_AUTH_SECRET`                                         | Signs sessions and OAuth queries                                                                                             | required                          |
| `KEYCLOAK_ISSUER`                                            | The realm URL, e.g. `https://auth.example.com/realms/lab`                                                                    | required                          |
| `KEYCLOAK_CLIENT_ID`, `KEYCLOAK_CLIENT_SECRET`               | The viewer's Keycloak client                                                                                                 | required                          |
| `KEYCLOAK_MCP_CLIENT_ID`                                     | The public client MCP tokens must be issued to                                                                               | `viewer-mcp`                      |
| `NEXTCLOUD_URL`, `NEXTCLOUD_USER`, `NEXTCLOUD_APP_PASSWORD`  | Where the files live                                                                                                         | required                          |
| `NEXTCLOUD_ROOT`                                             | The folder in that account the viewer owns                                                                                   | `viewer`                          |
| `NEXTCLOUD_OAUTH_CLIENT_ID`, `NEXTCLOUD_OAUTH_CLIENT_SECRET` | The Nextcloud OAuth 2 client members link their own account with; no Nextcloud import when empty                             | empty                             |
| `PORTAL_URL`, `PORTAL_SERVICE_KEY`                           | Where guest invitations are mailed from: a portal service key allowed to send invitations; no mail when empty                | `https://portal.winlab.tw`, empty |
| `ANTHROPIC_API_KEY`, `TRANSLATE_MODEL`                       | The Claude API key and model that translate and explain, reply to @Claude and sum up notes; none of it when the key is empty | empty, `claude-opus-5-5`          |
| `LLM_URL`, `LLM_API_KEY`, `OCR_MODEL`                        | The lab's OCR service (llm.winlab.tw) and a member's key there that reads PDFs into articles; no article view when the key is empty | `https://llm.winlab.tw`, empty, `mineru-standard` |
| `VIEWER_VERSION`                                             | Image tag                                                                                                                    | `main`                            |
| `VIEWER_BIND`, `VIEWER_PORT`                                 | Where web listens on the host                                                                                                | `127.0.0.1`, `3000`               |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                                | OTLP/HTTP endpoint for traces and error logs; off when empty                                                                 | empty                             |

## How it works

```mermaid
flowchart LR
  member[Member] -->|browser| pages[Pages and reader]
  agent[MCP client] -->|bearer token| mcp["/mcp"]
  pages --> actions[Actions]
  mcp --> actions
  actions --> pg[(Postgres)]
  member -->|"PUT /api/upload"| convert[Convert service]
  convert --> nc[(Nextcloud)]
  member -->|"GET /files"| nc
```

An upload streams to a temp file. A docx or pptx goes to the convert service (Gotenberg, LibreOffice inside) and comes back as PDF. Both files go to Nextcloud as `<root>/<document id>/v<n>.<ext>` and `v<n>.pdf`; only then is the version row written. The reader loads `/files/<id>/<n>` (access checked, streamed from Nextcloud) into pdf.js, which draws each page on a canvas with a selectable text layer. Marks are stored in page fractions, so they hold at any zoom. A member can also import from their own Nextcloud: they link it once through OAuth 2 (`/nextcloud/connect`), the tokens are sealed in Postgres, and the Nextcloud tab of Upload lists their folders. A file is bound to its document by its Nextcloud file id, so a rename, a move or another member opening the same shared file finds the same document. Nextcloud only binds the file: the document is shared in the viewer like any other, and another member who opens the file gets it only when it is shared with them. An editor checks the file for a newer version with one button in the version menu (a WebDAV SEARCH by file id with their own token) and syncs it as the next version. The Nextcloud app in `nextcloud/` adds an Open in Viewer item to the file menu, which shows `/embed/nextcloud?path=<path>` framed in a Nextcloud page; sign-in and linking open in a small window there. The article view (`?view=article`) starts with `read_article`: the server sends the version's PDF to the OCR service as a job (`/v1/ocr/jobs`, one GPU for the whole lab, so it may wait in line), keeps the job id in the `articles` row so a restart picks up the same job, and turns the returned markdown pages into blocks (`lib/article/parse.ts`): headings with levels from their numbers, paragraphs joined again where a column or a figure cut them, figures and tables with their captions and the figures and tables each paragraph mentions, equations, footnotes and references. Figure images go to Nextcloud as `v<n>-fig-<k>.jpg` beside the PDF and come through `/files/<id>/<n>/figures/<name>` with the same access check. The blocks never change after, so anything pointing at a block keeps its place. An xlsx or csv is read once, in a separate Node process, into chunks of 2,000 rows of display text plus one file for the workbook's layout; the sheet view fetches only the chunks in view. Only `lib/actions`, `lib/auth` and `lib/db` touch the database, and CI checks that every action is in the registry the MCP tools come from.

## Develop

```sh
bun install
cp .env.example .env.local   # point DATABASE_URL at a local Postgres, CONVERT_URL at Gotenberg
docker build -t viewer-convert convert && docker run -d -p 3001:3000 viewer-convert
bun run db:migrate
bun run dev
```

CI runs typecheck, lint, format, the design token check, the action registry check, the article parser's tests and a build, then builds both images and probes a real `docker compose up`. See [CLAUDE.md](CLAUDE.md) for the conventions.

## Limits

- Conversion is close, not exact: fonts are stand-ins, and pptx animations and some effects are lost.
- A mark belongs to the version it was drawn on; carrying open marks to a new version is not built yet.
- Sharing is per member; groups and share links are not built yet.
- The article view reads what the OCR sees: a scanned page, a figure drawn as text or a two-column table can come out out of order. PDFs over 10 MB or 100 pages stay PDF only.

## License

[MIT](LICENSE), made in a lab that reads every draft twice.
