# Notes for Claude

Call Helper works on its own first. Demo Training (the sibling folder
`../demo_builder`) is an optional companion; nothing here may depend on it.

## Demo Training connection

Everything about how the two talk is in `shared/bridge.js`: both IDs, the
messages, the snapshot Demo Training sends, and the actions it accepts. That
file is identical in both folders and MIT licensed (Demo Training is BUSL
1.1, Call Helper is open source).

- Changing `shared/bridge.js`: change it in both folders (copy it over).
- Changing anything it touches (`shared/demotraining.js`, `background.js`'s
  Demo Training section, the manifest's `web_accessible_resources`, the
  embedded view in `sidepanel/panel.js`): run `node tools/check-bridge.mjs`
  and fix anything it flags before calling the work done.
- Read what you understand from the snapshot and ignore the rest; only use an
  action if Demo Training lists it (`chDtAction` already checks).
- Demo Training shows this extension's own panel page in a strip at the
  bottom of its side panel (`?embed=dt`). New features belong in this panel
  and show up there by themselves. The closed strip (`viewCompact`) is
  chosen by hand: add to it only what's worth a glance mid-demo, about four
  lines. Use the CSS variables in `panel.css` so the embedded colours follow.
