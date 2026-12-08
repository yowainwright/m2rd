# m2rd

[![PR checks](https://github.com/yowainwright/m2rd/actions/workflows/test.yml/badge.svg?event=pull_request)](https://github.com/yowainwright/m2rd/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/yowainwright/m2rd)](https://github.com/yowainwright/m2rd/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

m2rd renders Mermaid diagrams in the terminal and browser. With Mermaid, you get a predictable starting point for your diagrams. With m2rd, you can see them on the fly and use basic tools to make them unique.

## Web app

Paste Mermaid into the [web editor](https://jeffry.in/m2rd/), adjust the diagram, and save it locally or download an image. The editor supports flowchart, sequence, state, class, ER, and Gantt diagrams.

To share a diagram, sign in with GitHub and click **Share**. The editor saves a snapshot to an unlisted GitHub Gist and copies a link that a guest can open.

## CLI

For even faster feedback, if you want to see your diagrams on the fly, you can install with Homebrew:

```sh
brew install yowainwright/tap/m2rd
```

From here, you can pipe Mermaid into the viewer:

```sh
printf 'flowchart LR\n  A[Hello] --> B[m2rd]\n' | m2rd
```

Or you can point the cli at Markdown files to view Mermaid:

```sh
m2rd chart.mmd
m2rd example.md another.md
m2rd docs/*.md
```

Use `n` for the next diagram, `p` for the previous one, and `q` to quit. Arrow keys or `h/j/k/l` scroll the diagram. The viewer requires an interactive terminal and supports flowchart, sequence, and state diagrams.

Export a single diagram to a new SVG file:

```sh
m2rd chart.mmd --output chart.svg
```

Run `m2rd --help` for layout, color, and styleguide options.

### Unreleased CLI features

The following commands are in the source build. Homebrew v0.0.19 supports the viewer and SVG export. Sharing also requires the matching site and API deployment.

Open a file or quoted Mermaid in the web editor without login:

```sh
m2rd chart.mmd --open
m2rd 'flowchart LR; A-->B' --open
```

Save a diagram to an unlisted GitHub Gist and print its share link:

```sh
m2rd chart.mmd --share
```

Sharing opens GitHub authorization each time. Credentials stay in memory for that invocation.

## MCP (beta)

m2rd also gives you acces to an mcp.

Connect a client that supports MCP 2026-07-28 to `https://m2rd-api.jeffry.in/mcp` and sign in with GitHub.

| Tool           | Input                                  | Result                                                                            |
| -------------- | -------------------------------------- | --------------------------------------------------------------------------------- |
| `render_text`  | `source`, optional `ascii` and `width` | CLI text for flowchart, sequence, and state diagrams                              |
| `create_graph` | `source`, optional `title`             | Frozen link and SVG for flowchart, sequence, state, class, ER, and Gantt diagrams |

MCP tools and GitHub saves share a limit of 10 operations per minute and 100 per UTC day per account. Inline SVG display depends on the MCP client.

## Run locally

```sh
mise install
pnpm install
pnpm run dev
```

See the [contributor guide](.github/CONTRIBUTING.md) for checks, releases, and API setup.

## License

[MIT](./LICENSE)
