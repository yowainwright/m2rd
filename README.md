# m2rd

[![PR checks](https://github.com/yowainwright/m2rd/actions/workflows/test.yml/badge.svg?event=pull_request)](https://github.com/yowainwright/m2rd/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/yowainwright/m2rd)](https://github.com/yowainwright/m2rd/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

m2rd renders Mermaid diagrams in the terminal and browser. With Mermaid, you get a predictable starting point for your diagrams. With m2rd, you can see them on the fly and use basic tools to make them unique.

## Web app

Paste Mermaid into the [web editor](https://jeffry.in/m2rd/), adjust the diagram, and save it locally or download an image. The editor supports flowchart, sequence, state, class, ER, and Gantt diagrams.

[<img src=".github/images/web-editor.png" width="560" alt="Mermaid source beside its flowchart in the browser. Passing tests lead to Merge, and failing tests lead to Revise.">](.github/images/web-editor.png)

<details>
<summary>See the canvas and styling controls</summary>

[<img src=".github/images/web-controls.png" width="560" alt="The browser editor in canvas focus mode, with the grid enabled and controls for node fill, shape, and edge markers.">](.github/images/web-controls.png)

</details>

Click **Share** to save a snapshot to an unlisted GitHub Gist and copy a link that a guest can open. If you are signed out, the editor opens GitHub sign-in and resumes the save afterward.

To make a shared diagram discoverable on GitHub, open its Gist, choose **Edit**, and change its visibility to **Public**. The same m2rd snapshot link still works. Making a Gist public is permanent and makes its revision history discoverable. [GitHub Gist visibility](https://docs.github.com/en/get-started/writing-on-github/editing-and-sharing-content-with-gists/creating-gists)

## CLI

```sh
# Install m2rd with Homebrew.
brew install yowainwright/tap/m2rd

# Or install with npm.
npm install --global @yowainwright/m2rd
```

```sh
# Pipe a two-node flowchart into the terminal viewer.
printf 'flowchart LR\n  A[Hello] --> B[m2rd]\n' | m2rd
```

```sh
# Open a Mermaid file.
m2rd chart.mmd

# Browse diagrams from two Markdown files in one session.
m2rd example.md another.md

# Read diagrams from Markdown files directly under docs/.
m2rd docs/*.md
```

Use `n` for the next diagram, `p` for the previous one, and `q` to quit. Arrow keys or `h/j/k/l` scroll the diagram. The viewer requires an interactive terminal and supports flowchart, sequence, and state diagrams.

[<img src=".github/images/terminal.png" width="480" alt="The terminal viewer displaying sharing.mmd. The CLI sends “Save diagram” to the API and receives a share link.">](.github/images/terminal.png)

```sh
# Export one diagram to a new SVG file.
m2rd chart.mmd --output chart.svg

# List layout, color, and styleguide options.
m2rd --help
```

### Open and share diagrams

The npm package and source build support these commands. Homebrew v0.0.19 supports the viewer and SVG export.

```sh
# Open a local diagram in the web editor without signing in.
m2rd chart.mmd --open

# Open the web editor with Mermaid source passed directly on the command line.
m2rd 'flowchart LR; A-->B' --open
```

```sh
# Save the diagram to an unlisted GitHub Gist and print its share link.
m2rd chart.mmd --share
```

Sharing opens GitHub authorization each time. Credentials stay in memory for that invocation.
Before contacting the API, the CLI asks: `Send this diagram to m2rd-api.jeffry.in and save a secret GitHub Gist? [Y/n]` Press Enter to continue, or `n` or Ctrl+C to cancel. Use `--share --yes` to skip confirmation in scripts. Piped Mermaid input uses the terminal for confirmation when one is available.

## MCP (beta)

Connect a client that supports MCP 2026-07-28 to `https://m2rd-api.jeffry.in/mcp`. Authorization opens GitHub sign-in when needed, then asks for consent before returning to the client.

| Tool           | Input                                  | Result                                                                            |
| -------------- | -------------------------------------- | --------------------------------------------------------------------------------- |
| `render_text`  | `source`, optional `ascii` and `width` | CLI text for flowchart, sequence, and state diagrams                              |
| `create_graph` | `source`, optional `title`             | Frozen link and SVG for flowchart, sequence, state, class, ER, and Gantt diagrams |

MCP tools and GitHub saves share a limit of 10 operations per minute and 100 per UTC day per account. Inline SVG display depends on the MCP client.

## Architecture

### Browser editor

```mermaid
flowchart LR
    Input[Mermaid editor] --> Workspace[XState workspace]
    Workspace -->|Source| Renderer[Mermaid renderer]
    Renderer -->|Nodes and edges| Workspace
    Workspace --> Canvas[React Flow canvas]
    Canvas -->|Layout and style edits| Workspace
    Workspace <-->|Save and restore| Local[(IndexedDB via Dexie)]
```

### CLI and MCP rendering

```mermaid
flowchart LR
    CLI[CLI] --> Text[Terminal renderer]
    Text --> Viewer[Interactive viewer]
    CLI -->|--output| SVG[Mermaid SVG export]
    MCP[MCP server] -->|render_text| Worker[Render worker]
    MCP -->|create_graph| Worker
    Worker -->|Text job| Text
    Worker -->|Graph job| Graph[Editor graph renderer]
    Worker -->|Graph job| SVG
```

### Saving and reopening a local diagram

```mermaid
sequenceDiagram
    actor Author
    participant Editor as Browser editor
    participant Store as IndexedDB via Dexie
    Author->>Editor: Move a node and click Save
    Editor->>Store: Save source, graph elements, and view
    Store-->>Editor: Saved workspace version
    Author->>Editor: Reopen that version
    Editor->>Store: Read workspace and version
    Store-->>Editor: Source and saved layout
    Editor-->>Author: Display the diagram with the node in place
```

### Opening a shared diagram as a guest

```mermaid
sequenceDiagram
    participant Author as Signed-in editor
    participant API as m2rd API
    participant Gist as GitHub Gists
    participant Guest as Guest editor
    Author->>API: Share snapshot
    API->>Gist: Save unlisted Gist
    Gist-->>API: Gist ID and revision
    API-->>Author: Link to that revision
    Note over Guest: Guest opens the link
    Guest->>API: Request snapshot by ID and revision
    API->>Gist: Read that revision
    Gist-->>API: Snapshot
    API-->>Guest: Snapshot to open in the editor
```

## Run locally

```sh
# Install the tool versions configured for this project.
mise install

# Install workspace dependencies.
pnpm install

# Start the development server.
pnpm run dev
```

See the [contributor guide](.github/CONTRIBUTING.md) for checks, releases, and API setup.

## License

[MIT](./LICENSE)
