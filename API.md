# 独立桌宠 HTTP API

所有业务接口以 `/dsh-pet-7340` 为前缀，由独立服务提供，默认端口 3080。`7340` 不是端口号。无需 DSH 的命令、会话或插件服务。

配置令牌时需带 `?token=<令牌>` 或服务设置的 HttpOnly `token` Cookie；不要在文档中记录真实令牌。远程部署还需 HTTPS 与防火墙。[OpenAPI 契约](openapi.yaml) · [运行说明](dsh-pet/README.md)。

## 接口

| 方法与路径（省略业务前缀）      | 用途                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET /state`                    | 已发布状态：`sections.balance` 与 `pets.<id>.say/anim`；无工作状态或通知 section               |
| `GET /config`                   | 内置默认、用户配置、角色项目合并后的条目集合                                                   |
| `PUT /config`                   | 保存 main 用户配置，返回成品集合；未提交的可选实例字段按 id 沿用旧值                           |
| `POST /config`                  | 用默认配置覆盖用户主配置；有破坏性，操作前备份                                                 |
| `PUT /config/file`              | 高级编辑：JSON 对象整份覆盖用户主配置，返回 `{ok,user}`                                        |
| `GET /config/meta`              | 用户配置、素材和存储路径                                                                       |
| `GET /models`                   | 当前模型适配层提供的清单                                                                       |
| `GET /chat?pet=<id>`            | 某实例最近记忆窗口                                                                             |
| `POST /chat?pet=<id>`           | JSON `{text}` 发起对话，生成回复、保存记忆并写入 say                                           |
| `POST /whisper?pet=<id>`        | 手动碎碎念，需自身有说话动画池；自动碎碎念默认只有 main 开启                                   |
| `POST /balance`                 | 刷新 DeepSeek 官方余额，结果在 state 回读                                                      |
| `POST /broadcast?pet=<id>`      | JSON `{text,image?}` 发布外部文本，不调用模型                                                  |
| `POST /anim?pet=<id>`           | JSON `{name}` 点播该实例所属条目动画池中的动作                                                 |
| `POST /pet-clone`               | JSON `{id}` 添加分身，每条目最多 8 个额外分身                                                  |
| `POST /pet-clone-remove`        | JSON `{id}` 移除分身，不可移除本体                                                             |
| `POST /pet-update`              | JSON `{id,size?,display?,position?,assetRoot?,whisperEnabled?,balanceEnabled?,whisperPrompt?}` |
| `POST /reload`                  | 重启本机桌面 Helper；服务器无图形环境时不会更新 Windows exe                                    |
| `GET /thumb/{assetRoot}/{file}` | `.webm`/`.mov` 动画；支持单段 Range（206/416）                                                 |
| `GET /font/{file}`              | 字体                                                                                           |
| `GET /pic/{file}`               | 光标图标；配图使用 `/pic/memes/{assetRoot}/{file}.png`                                         |

主配置保存请求的 `pets` 是保存后的列表，不是只改一只的增量列表；省略其他实例会将它们从主配置移除。局部实例更新用 `/pet-update`。人设为**条目级**，改分身的人设会影响同条目的其他实例。

独立服务还提供 `/pet/`、`/pet/settings.html`、`GET /health` 与 `POST /shutdown`（不在业务前缀内，受同一访问控制保护）。

## 数据流与失败

动作接口可能 HTTP 200 但 `ok:false`，必须检查响应体；不要只看状态码。余额刷新返回动作回执，真实金额或诊断失败在 `/state` 的 `sections.balance.data`。失败不弹气泡，不代表外部接口保证永不失败。

每个叶子形如 `{counter,data}`。首次读记基线，之后 counter 变化才处理。id 可以含点，提取 `pets.<id>.say` 中的 id 应按固定前后缀切片，而非按 `.` 拆分。`GET /state` 不触发模型调用。

睡觉、音效与 S/R 页面快捷键由渲染端处理，当前没有对应远程睡觉或音效 HTTP 动作接口。全局快捷键位于 Windows 壳主进程，不能仅靠服务端更新生效。

## 示例（使用占位凭证）

```bash
BASE=http://127.0.0.1:3080/dsh-pet-7340
TOKEN='<你的访问令牌>'
curl -s "$BASE/state?token=$TOKEN"
curl -s -X POST "$BASE/anim?pet=main&token=$TOKEN" \
  -H 'content-type: application/json' -d '{"name":"东张西望"}'
curl -s "$BASE/state?token=$TOKEN"
```

完整参数与响应见 [OpenAPI](openapi.yaml)。动画名必须取自该角色的配置，不可用主角色素材名替代其他角色。
