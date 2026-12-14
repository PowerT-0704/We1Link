# 微连使用指南

[返回首页](../README.md) · [下载 v1.1.0](https://github.com/PowerT-0704/We1Link/releases/tag/v1.1.0) · [提交问题](https://github.com/PowerT-0704/We1Link/issues)

<a id="verify"></a>
## 下载安装与校验

在 Windows x64 上，将[安装程序](https://github.com/PowerT-0704/We1Link/releases/download/v1.1.0/We1Link-Setup-1.1.0.exe)和[校验文件](https://github.com/PowerT-0704/We1Link/releases/download/v1.1.0/We1Link-Setup-1.1.0.exe.sha256)保存到同一目录。在该目录打开 PowerShell，执行下列命令。

```powershell
$file = 'We1Link-Setup-1.1.0.exe'
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw) -split '\s+')[0]
$actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
$actual -eq $expected
```

返回 `True` 表示文件与校验值一致。若返回 `False`，请停止安装，检查来源并重新下载。安装程序未签名，Windows 可能提示未知发布者。文件校验不能证明发布者身份。

已有微连的用户请先从系统托盘退出旧版，再运行安装程序。微连与岚连使用独立的数据目录，请避免同时启动两个客户端守护同一网络。

## 连上第一台设备

1. 接入宿舍网线，或在 Windows 选择校园无线网络，例如 `WIFI-STU` 或 `CDUTYB-WEB`。先确认网络可信，学校认证门户使用 HTTP。
2. 没有已保存账号时会出现引导。新用户需阅读隐私说明并勾选参与在线守护统计，才能进入账号设置。已撤回参与的用户清空账号后仍保留原选择。
3. 选择主题，输入学号、密码和运营商。完整账号可以直接粘贴，只用免费校园网时可不填运营商。通常保留「自动识别」即可。
4. 点击「保存并开始」，再在连接概览点击「连接校园网」。第一次使用宿舍网络时需要核对并确认。已通过浏览器登录的用户可以点「刷新状态」同步。

保存密码时使用系统加密。若系统加密不可用，可重试或选择「仅本次使用」。退出后不会保留仅本次使用的密码。

<a id="auto"></a>
## 让微连随开机连接

| 设置 | 作用 |
| --- | --- |
| 开机自启动 | 登录 Windows 后在托盘中运行微连。 |
| 启动后自动连接 | 在可信网络就绪后使用已保存的启动账号尝试认证。请先手动成功连接一次，在「网络管理」中确认已记住校园网并指定启动账号。 |
| 断线自动重连 | 确认离线后尝试恢复。检测间隔默认 10 秒，可设置为 3–3600 秒。夜间节能或连续失败时会延长等待。 |
| 无线接续 | 默认由 Windows 连接 Wi-Fi。开启接续后，微连才会尝试已保存的可信校园无线网络。 |

在微连内注销或暂停守护会停止自动重连。如果在浏览器中下线而微连仍在守护，客户端可能重新连接。想保持离线，请先暂停守护。

## 常见问题

<details>
<summary><strong>插着网线，为什么开机仍没有登录？</strong></summary>

先检查网卡是否获得地址，再检查启动账号、是否保存密码和校园网的记住状态。开机前两分钟内微连会补查网卡状态，之后继续监听网络变化。请在「活动日志」核对认证入口和失败原因。密码错误、验证码、设备限制或连续失败都可能暂停自动认证。

</details>

<details>
<summary><strong>已经能上网，首页为什么仍显示未认证？</strong></summary>

手机 USB 共享网络和校园网可以同时存在。微连需要确认校园网卡对应的校方入口和登录状态。请检查「网络管理」中的接入模式，确认网线或 Wi-Fi 已就绪，再刷新状态。

</details>

<details>
<summary><strong>怎样停止在线守护统计，或者删除本地账号？</strong></summary>

在「应用设置 → 隐私与统计」关闭参与，客户端立即停止上报随机安装标识。查询在线人数、读取公告或主动留言仍需访问开发者服务。可在「网络管理」中删除已保存的账号。卸载默认保留本机数据，目录为 `%APPDATA%\We1Link`。

</details>

<details>
<summary><strong>如何反馈问题？</strong></summary>

记录微连版本、Windows 版本、有线或无线、复现步骤和错误提示，使用「消息中心」留言或[提交 Issue](https://github.com/PowerT-0704/We1Link/issues/new)。公开截图前请遮挡学号、姓名、地址和会话信息。账号欠费、设备上限与校园网维护问题请联系校方网络服务渠道。

</details>
