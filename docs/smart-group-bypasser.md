> 🌀 **Nougan Suite** · [← Back to docs](README.md)

# 🎛️ Smart Group Bypasser

A compact workflow-control node that collects your ComfyUI groups and gives each one a real **enable / bypass** switch.

Each row also has its own **×** button, so groups you never need to control can be removed from the node without deleting or changing the workflow group itself.

- No rgthree dependency.
- No inputs, outputs, or Python execution class.
- Groups and their states refresh automatically.
- Hidden rows are saved per node in the workflow.
- Works with groups in subgraphs; mode changes recurse into subgraph nodes.

## 🚀 Quick start

1. Add **Smart Group Bypasser (Nougan)** from **Nougan/Workflow**.
2. The node fills with the workflow's groups.
3. Click a row's knob to switch that group **on** or **off**.
4. Click **×** on any row you do not want to see.
5. Click **Restore** in the header to return all hidden rows.

The node is a frontend-only controller. It does not need to be connected to the execution graph.

## 🎚️ Row controls

| Control | Action |
|---|---|
| Group name, `yes` / `no`, or knob | Toggle the whole group between enabled and bypassed |
| Arrow | Centre and zoom the canvas to that group |
| **×** | Hide only this row from the Smart Group Bypasser |
| Header **Restore** | Restore every hidden row on this node |

The coloured strip on the left of a row follows the workflow group's colour.

### What `yes` and `no` mean

- **`yes`** — the group is active. Its nodes are set to ComfyUI's normal `ALWAYS` execution mode.
- **`no`** — the group is bypassed. Its nodes are set to bypass mode `4`.

These are real node-mode changes, not just a visual switch. Queueing the workflow uses the resulting enabled or bypassed state.

If a group contains a mixture of enabled and bypassed nodes, the row shows **`yes`** when at least one member is active. Switching it off bypasses the whole group; switching it on again enables the whole group.

## ❌ Hiding rows versus deleting things

The **×** button is the intended way to declutter the node.

Clicking **×**:

- removes the row from this Smart Group Bypasser;
- does **not** delete the workflow group;
- does **not** delete any nodes;
- does **not** enable or bypass the group;
- does not affect the hidden lists on other Smart Group Bypasser nodes.

> **Important:** ComfyUI's ordinary right-click **Remove** command deletes the entire Smart Group Bypasser node. Use the row's **×** button instead. If you accidentally delete the node, use ComfyUI's undo command.

## ♻️ Restoring hidden groups

The header's **Restore** button shows how many rows are hidden. Click it to return all of them at once.

Restoring a row only changes its visibility. It deliberately preserves the group's current enabled or bypassed state.

The same action is available in the node's context menu as **Restore hidden groups**. That menu entry is disabled when nothing is hidden.

Hidden-row visibility is stored in the node's properties. Save the workflow after changing it if you want the layout to be available the next time the workflow loads.

## ⚡ Bulk actions

Right-click the node background to access:

- **Bypass all visible groups** — switches off every row currently shown.
- **Enable all visible groups** — switches on every row currently shown.
- **Toggle all visible groups** — flips every visible row individually.
- **Restore hidden groups** — returns all hidden rows without changing execution modes.

Bulk actions intentionally skip hidden rows. A hidden group keeps its current state until you change it elsewhere or restore its row.

## 🧭 Group discovery and navigation

The node automatically collects groups from the workflow and its subgraphs, ordering them by their canvas position. Newly created groups appear on the next refresh, and deleted groups disappear.

Use the row's **arrow** to centre the canvas on a group and zoom towards its bounds. This is useful when a large workflow contains groups that are far apart.

Changes made outside the Smart Group Bypasser are reflected in its rows automatically. Because groups can overlap, changing one group can also change the state shown for another group containing some of the same nodes.

## 🛠️ Installation and updates

The frontend file is:

```text
web/nougan_smart_group_bypasser.js
```

It is registered as a frontend-only feature in the suite's `__init__.py`. No additional Python node module is required.

After installing or updating:

1. Restart ComfyUI.
2. Return to the workflow tab.
3. Hard-refresh the browser with **Ctrl+F5** so the old JavaScript is not reused.
4. Add a fresh **Smart Group Bypasser (Nougan)** node if an existing node still appears to use the old layout.

The Nougan startup banner lists **Smart Group Bypasser** as a loaded web extension when the file is present.

## 🔧 Troubleshooting

### There is no × on the group rows

The browser is probably running an older copy of the frontend file. Replace `web/nougan_smart_group_bypasser.js` with the current version, restart ComfyUI, and use **Ctrl+F5**.

Check the Nougan startup banner for the **Smart Group Bypasser** web-extension entry.

### ComfyUI's Remove command deleted the whole node

That command belongs to ComfyUI's node context menu; it is not a row-removal command. Undo the deletion and use the **×** on the individual row instead.

### A knob changes but the group does not execute correctly

Update to the current frontend file and hard-refresh the browser. Current versions change the actual execution mode of every group member, including nodes inside subgraphs.

Also check the group's spatial bounds: ComfyUI determines membership from the nodes inside the group. Use the row's arrow to locate the group and confirm that the intended nodes are inside it.

### A group is missing from the node

Click **Restore** first in case the row was hidden earlier. If it is still absent, confirm that the group exists in the loaded workflow and that it has not been deleted from the canvas.

### One group changes when I toggle another

The groups probably overlap and share one or more nodes. Each row reflects the actual modes of its members, so changing shared nodes through one group updates the state shown by the other.

### I hid the wrong row

Click **Restore**. No execution modes were changed when the row was hidden, so no further cleanup is needed.

### Hidden rows return differently after reloading

Save the workflow after hiding or restoring rows. Visibility belongs to each Smart Group Bypasser node, not to a global browser setting; copying the node copies its hidden-row configuration as well.

## 🧩 Technical summary

| Item | Value |
|---|---|
| Node type | `NouganSmartGroupBypasser` |
| Display title | `Smart Group Bypasser (Nougan)` |
| Category | `Nougan/Workflow` |
| Frontend file | `web/nougan_smart_group_bypasser.js` |
| Enabled mode | `LiteGraph.ALWAYS` |
| Disabled mode | `4` (ComfyUI bypass) |
| Saved visibility property | `hiddenGroups` |
| Backend dependency | None |
| rgthree dependency | None |
