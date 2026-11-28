# Codex Taskboard

看板与 Codex 插件共用项目内的任务文件。看板主界面有待处理、处理中和等待确认三栏，项目知识与已完成任务可单独展开。点开卡片即可编辑任务专属逻辑链。

## 启动与安装

从仓库根目录执行以下命令。开发服务监听 `127.0.0.1:4178`，并以该仓库为工作项目。

```powershell
npm.cmd --prefix plugins/codex-taskboard ci
npm.cmd --prefix plugins/codex-taskboard run dev
```

首次安装时，在仓库根目录的另一个终端运行以下命令。已安装的插件可在 Codex 中使用 `codex-taskboard:taskboard` 技能。

```powershell
codex plugin marketplace add .
codex plugin add codex-taskboard@latalesrc-local
```

在 Codex 的浏览器面板打开 [本地看板](http://127.0.0.1:4178/)。打开任务卡后，入口在顶层，出口在底层。新节点默认加入当前中间层，通过属性区的「节点层级」移动，通过端口或连接模式建立跨层关系。向上返回的反馈线用虚线标记。在右侧填写节点指引、证据来源与完成条件。任务修改自动保存。

## Codex 编辑与续接

`taskboard_catalog` 返回当前项目、看板地址以及每个操作的 JSON Schema。`taskboard_run` 接受操作名和输入对象。读取任务后，用 `patch_workflow` 提交当前修订和一批局部节点或关系编辑。写入冲突时重新读取最新修订并合并修改。画布同步接收 Codex 的更新。

`save_checkpoint` 保存当前节点、证据和下一步。恢复时调用 `get_task` 读取逻辑链和最近的续接记录。`search_knowledge` 可返回项目知识的来源路径与摘录。项目文件保存在 `.codex-taskboard/tasks/` 与 `.codex-taskboard/knowledge/`，索引可以重建。

## 开发热更新

UI 文件保存后通过本地事件连接自动刷新。编辑中的图保留在本机草稿中，服务器接受写入后更新任务修订。发生冲突时可以导出本机草稿并载入服务器的最新版本。

将可热加载操作放在 `actions/*.mjs`，默认导出由操作名映射到 `{ description, schema, run }` 的对象。运行中的服务在下一次工具调用时加载新增或修改的操作。加载失败时沿用上一次有效的操作集，并在目录和健康检查中报告错误。Codex 的两个 MCP 入口保持固定，新增操作可通过目录发现。修改传输监听器或安装清单时分别重新启动服务或重新安装插件。

```powershell
npm.cmd --prefix plugins/codex-taskboard test
```

## 认证知识与任务经验

画布的「认证知识修复循环」可对所选验证节点执行初检、修订和复验。目前启用「验证节点必须填写完成条件」。通过复验的修订会自动生成候选经验，可在画布确认认证。任务文件记录规则指纹、检查和修改内容，知识文件保存原任务和节点引用。

Agent 可用 `search_certified_knowledge` 查找已认证条目，然后用 `patch_workflow` 把经验应用到任务的节点和关系。专用 `run_repair_cycle` 执行确定性检查。实际任务的回归结果应伴随证据记录在 `save_checkpoint`，并可通过 `archive_task_experience` 或画布的「归档任务经验」保存适用条件、处理方法和复验结果。候选进入看板的「项目知识」，经审核后供后续任务检索。

初次打开会以紧凑卡片自动适应窗口。画布工具栏支持缩放，也可以按 Ctrl 滚轮缩放。在卡片右下角拖动调整尺寸，或在属性区输入宽度与最小高度。尺寸随任务保存。

分层流程使用 `workflow.layout = "layered"`。入口和出口通过节点的 `role` 保存。中间节点通过整数 `layer` 分组，同层按节点保存顺序从左到右排列。画布根据卡片尺寸计算坐标。
