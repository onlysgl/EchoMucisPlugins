# EchoMucisPlugins

自用 EchoMusic 插件集合。

## 插件列表

| 目录 | 说明 |
| --- | --- |
| `kugou-portrait-lyrics` | 酷狗橙红竖屏歌词页皮肤，当前行高亮、上下歌词渐隐。 |
| `kugou-vip-checkin` | 酷狗概念版自动领 VIP：听歌时自动签到并领取听歌升级奖励，支持手动补领与结果记录。 |

## 作为在线插件源使用

在 EchoMusic「插件管理」中添加 GitHub 插件源，填入本仓库地址：

```text
https://github.com/onlysgl/EchoMucisPlugins
```

EchoMusic 会读取根目录 `echo-plugins.json` 索引，再按各插件目录下的 `manifest.json` 加载。

## 本地安装

1. 在「插件管理」中点击「打开目录」。
2. 把对应插件文件夹完整复制到插件目录（不要多套一层目录）。
3. 回到插件管理刷新并启用。

## 目录约定

- 每个插件一个独立目录，内含 `manifest.json`、`index.js`、`icon.svg` 等。
- 根目录 `echo-plugins.json` 只维护 `id`、`path`、`repo`、`homepage`、`tags`；版本、作者、入口、能力与兼容性以各插件 `manifest.json` 为准。
