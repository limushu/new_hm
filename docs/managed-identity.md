# 托管账号与用户自选云：部署与接入

用户已确认统一案笺身份，可以绑定 Apple、Google 和 Microsoft，案件保存到用户选择的云；按不需要自管服务器的 Supabase 托管方案接入。

2026-12-13 已恢复原托管项目，验证公开登录入口，部署每日摘要短信函数和数据表。腾讯云短信配置和手机实收待验收。[生产部署记录](https://github.com/limushu/new_hm/actions/runs/49118087856) · [驱动接入地图](design/platform-driver-map.md)。

## 方案与边界

采用 Supabase Auth 管理统一用户 ID、OAuth 登录和身份绑定；Apple、Google、Microsoft（Supabase provider 名为 `azure`）是登录方式。Apple 私密转发邮箱可能与其他登录邮箱不同，须提供明确的绑定/解绑流程。客户端只信任服务端确认的用户 ID，不按邮箱自己拼接账号。托管服务可能按已验证邮箱自动关联身份，正式接入时还需核对并验收其账号策略，不宣称已经实现完全手动的关联规则。

Supabase Postgres 保存账号显示资料、工作区目录、云存储绑定与不含令牌的远端定位信息。Windows 用户主动开通短信时，服务另外保存收件绑定、短期验证码校验和投递记录。案件、正文、关系、属性、材料和录音仍由本地 SQLite 与用户选定的 iCloud / OneDrive / Google Drive 承载。登录提供器与存储提供器分开；同一工作区的所有设备必须访问同一份云端数据。

第一期没有团队共享或跨用户邀请，数据库仅允许所有者访问目录。若增加团队，须新建成员模型、授权与测试，不能简单放宽现有 RLS。

当前 [同步内核](cross-device-sync.md) 的会话绑定“案笺用户 ID + 工作区 ID + 云存储账号”。退出或切换登录账号不能继续沿用前一账号的工作区状态；同一云账号也不能替代案笺身份检查。

## 服务端资料

- [账号目录迁移](../supabase/migrations/202611160001_account_catalog.sql)：账号资料、云绑定、工作区、外键与行级权限；不存案件内容或云令牌。
- [删除账号入口](../supabase/functions/delete-account/handler.ts)：向 Auth 服务验证 bearer，只删除该会话对应的用户；客户端指定其他用户 ID 无效。Apple 已绑定时须先重验证并提供可撤销的刷新令牌，服务端撤销 Apple 授权后再删除账号。Apple 配置或撤销失败时保留账号并返回失败。
- [Supabase 本地配置](../supabase/config.toml)：允许的原生回调与手动身份绑定；实际 OAuth 提供器仍需在托管项目中配置。
- [公共客户端配置检查](../scripts/identity-config.mjs)：接受 Project URL 与 publishable/anon key，拒绝 service_role、secret key、用户访问令牌或非 HTTPS 地址。

`npm run identity:prepare` 生成 `artifacts/identity/`，包含迁移 SQL、删除函数和此说明。不创建项目、不启用真实登录；只包含公开客户端配置，不包含管理凭据或私钥。

## 首次开通

1. 在 [Supabase Dashboard](https://supabase.com/dashboard) 注册并创建项目；选择适合的区域及套餐，付费资源由用户决定。项目密码自行保管，不发送到聊天或提交到仓库。
2. 从项目连接/API 页面取得 **Project URL** 和 **publishable key**（旧项目可用 `anon` key）。这两项是公开客户端配置。`service_role`、secret key、数据库密码和三家 OAuth 私钥都不能放入安装包。
3. 将迁移 SQL 在项目 SQL Editor 执行一次，或使用下面的自动部署流程。两种初始化方式择一；现有同名表不应被脚本静默覆盖。
4. 在 Auth URL Configuration 添加原生回调 `anjian://auth/callback`。桌面其他回调如后续采用 loopback，需与已实现客户端严格匹配后再加入，不使用宽泛生产通配符。
5. 在 Auth Providers 配置 Apple、Google、Azure。提供器的服务器回调为该项目的 `/auth/v1/callback`，与返回原生 app 的回调不同。Apple Web 登录需要 Services ID、签名密钥和有效的 client-secret JWT；Google 需要 OAuth 应用；Azure 需要 Microsoft Entra 应用及正确的账户范围。个人 Microsoft 账号与组织租户都需按实际目标验收。
6. 启用托管服务的 manual identity linking。验证首次注册、已有账号登录、Apple 私密邮箱、绑定已有他人身份、解绑最后一个身份、撤销登录授权与账号删除。

Project URL 和 publishable/anon key 可以提供给开发者用于客户端接入。其他凭据通过托管控制台或 GitHub Secrets 配置，不直接发聊天。

## 自动部署资料

[Hosted identity preparation](../.github/workflows/identity.yml) 仅允许 main 手动触发。默认只检查和打包资料；`apply=true` 才会调用管理 API 执行迁移并部署 Edge Function。`configure_auth=true` 独立配置原生回调和手动身份绑定，保留已有回调、正式 Site URL 与提供器凭据；只有未设置或默认 localhost 的 Site URL 才会替换为原生回调。不启用或代建三家 OAuth 应用。

实际部署以仓库中的 `supabase/client.public.json` 为项目定位，不必额外设置仓库变量；需要 GitHub Secret `SUPABASE_ACCESS_TOKEN`（Supabase 个人管理令牌）。不把管理令牌交给客户端。脚本不会创建新项目、选择付费套餐或修改三家 OAuth 应用；两个显式开关分别控制目录/函数部署与原生认证路由配置。工作流只输出权限、开关和配置是否存在等脱敏状态，不打印令牌或完整 Auth 配置；GitHub 连接无法读取 Secrets 列表时也可以通过这一方式检查。API 和 CLI 通过环境读取令牌，不将其放在命令参数中。

Edge Function 使用平台注入的 `SUPABASE_URL`、`SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY`。Apple 账号删除另外需要函数私密配置：`APPLE_KEY_ID`、`APPLE_TEAM_ID`、`APPLE_OAUTH_CLIENT_ID`、`APPLE_PRIVATE_KEY`；与实际 Apple OAuth 应用保持一致。这些值只放在 Supabase Function Secrets。函数每次生成短时 client-secret JWT，不把 Apple 私钥或刷新令牌写进日志、目录表或响应。

账号删除入口当前针对原生客户端，不提供浏览器 CORS 接口。日后增加 Web 端须单独配置允许来源。账号目录删除会级联清除自己的服务端元数据，不代表已经删除用户云盘中的案件文件；产品删除流程还须明确本机与外部云内容的处理范围。

## 客户端接入与剩余工作

当前调用链为[账号设置](../src/features/settings/AccountSettings.tsx) → [账号 IPC](../src-tauri/src/subsystems/identity/mod.rs) → [IdentityService](../crates/hm-application/src/identity.rs) → [IdentityDriver](../crates/hm-runtime/src/platform/identity.rs) / [托管 HTTP 适配](../crates/hm-application/src/identity/hosted.rs)。iOS/iPadOS 使用 [Rust 桥](../crates/tauri-plugin-hm-identity/src/ios.rs) → [ASWebAuthenticationSession](../crates/tauri-plugin-hm-identity/ios/Sources/IdentityPlugin.swift) 与[设备专属钥匙串](../crates/tauri-plugin-hm-identity/ios/Sources/IdentityCredentials.swift)。桌面及 Android 返回未支持，不以浏览器存储代替安全驱动。

登录采用随机 PKCE S256，严格检查回调并向 Auth user 接口验证身份；绑定必须返回同一个案笺用户，最后一种登录方式不能解绑。刷新凭据只写入原生钥匙串，标记 WhenUnlockedThisDeviceOnly 且不参与 iCloud Keychain；UI IPC 仅返回公开账号资料，不返回访问/刷新令牌。凭据不进入 localStorage、普通设置、SQLite 或同步快照；服务端的 secret/service_role 不进入原生客户端。阻塞网络与系统授权在独立工作线程运行，不获取业务数据库锁。

设置页支持查询配置、登录、绑定、解绑、退出和显式确认删除；未配置的登录方式禁用，网络异常可重试。退出登录可以离线执行并保留本机案件。删除调用已部署的服务端入口，失败时不清除账号；Apple 缺少可撤销授权时重新授权，仍无刷新令牌则拒绝删除。Apple OAuth 和撤销配置需与真实 Services ID 匹配后完整验收，不能以模拟测试代替。

隐私说明与 iOS 根目录隐私清单覆盖可选账号的用户标识、邮箱和显示名称，标记为与用户关联、用于 App 功能且不跟踪。案件正文和录音未进入账号服务，不列为该服务收集的数据；商店隐私问卷仍需按新构建实际行为同步填写。签名产物校验会核对打包的隐私清单，上传后另行只读检查 Apple 处理状态和内部测试状态，不把上传接受当作已经可安装。

统一账号登录不等于已获得云盘权限。首次选择工作区云服务时还要完成对应数据授权，存储驱动必须验证云账号与绑定一致。iCloud 私有容器还需要 Apple App ID 能力、容器及发行签名；OneDrive/Google Drive 需要相应 OAuth 数据权限和令牌刷新。切换云服务是迁移流程，不是切换一个登录按钮。

缺少 OAuth 配置或客户端接入时，不展示可用登录或“已同步”的假状态。接好上述资料后还须完成真实登录/绑定/删除、签名包、生产云权限和至少两台设备的验收，才能开放功能。

下一步在 Supabase Auth Providers 中配置所需平台，服务器回调统一为 `https://vfbufazqpzetjkmkvjwp.supabase.co/auth/v1/callback`。Apple 需要 Services ID 和有效 client-secret JWT，Google 需要 Web OAuth client ID/secret，Microsoft 需要 Entra 应用 client ID/secret 与正确账户范围。凭据由平台所有者在对应控制台配置，不发送聊天。iOS 的 `anjian` URL scheme 已加入工程模板，但它不能替代上述 OAuth 应用注册。

Apple 的逐步操作与仓库 Secret 名称见[开通 Apple 登录](apple-sign-in-setup.md)。工作流新增 `configure_apple=true` 开关，只在显式选择且四项 Sign in with Apple 凭据齐全时生成 JWT、配置提供器和删除授权撤销凭据。默认不会启用 Apple，现有 App Store Connect API 密钥不能替代 Apple 登录密钥。

## 已有验证

测试在真实 PostgreSQL 引擎（PGlite）中运行迁移和 RLS，覆盖匿名拒绝、跨用户访问、身份字段不可冒认、跨用户/提供器绑定拒绝、令牌字段拒绝、引用约束和账号删除级联。删除函数测试验证服务端用户 ID、无效会话、请求大小、故障时不假报成功，以及 Apple ES256 签名和撤销先于删除的顺序。

客户端新增 9 项 Rust 用例测试：PKCE/回调、公开状态不含令牌、未配置不授权、绑定账号错配/不可信网址、续期与钥匙串失败、离线退出、最后身份保护和删除边界；新增 4 项触屏界面回归。iOS 原生测试新增钥匙串读写/替换/隔离/删除、非法项目、授权 URL 和迟到回调隔离；原生编译及测试结果须以本次 CI 记录为准。

2026-11-16，[与签名包同一源码的原生验证](https://github.com/limushu/new_hm/actions/runs/43979143545)通过全部 26 项测试，包含上述 4 项账号测试；测试宿主由 Xcode 统一签名，调用真实系统钥匙串。测试不执行真实用户授权，也不替代 iPhone 上的 Apple 登录/删除验收。[1.7.7（31.1）签名任务](https://github.com/limushu/new_hm/actions/runs/43979292574)已完成上传并实际读到 Apple 的 `VALID` / `IN_BETA_TESTING` 状态，版本、回调 scheme 和包内隐私清单已核对。

Rust 同步测试使用两份隔离 SQLite 和可替换内存云驱动，验证版本接续、附件复用、离线失败、账号隔离、并发冲突和保留双方版本。这些测试不代表真实登录或实际云盘同步已经可用。

## 线上部署与验证记录

用户提供的项目为 `vfbufazqpzetjkmkvjwp`，公开服务地址与 publishable key 保存在 [client.public.json](../supabase/client.public.json)。2026-11-16 已执行以下操作，管理凭据只由仓库 Secret 交给工作流：

- [账号目录与函数部署](https://github.com/limushu/new_hm/actions/runs/43887889810)：在 14:39 UTC 成功应用迁移并部署 `delete-account`。三个目录表为 `account_profiles`、`cloud_bindings`、`workspaces`。
- [认证路由配置与权限复核](https://github.com/limushu/new_hm/actions/runs/43888944441)：在 14:45 UTC 确认 `anjian://auth/callback` 已列入允许回调，manual identity linking 已开启；三个目录表均启用 RLS，匿名角色没有 SELECT 权限，认证角色具备受策略约束的 SELECT 权限。该次运行的 12 项账号测试通过。
- 使用公开 key 实测三个目录表的匿名查询均返回 HTTP 401 / PostgreSQL `42501`；没有读取用户记录。删除接口 GET 返回 405，缺少会话或使用无效 bearer 的 POST 返回 401；没有执行真实用户删除。

- [Apple 登录配置](https://github.com/limushu/new_hm/actions/runs/43899614713)：15:44 UTC 使用用户新增的四项 GitHub Secrets 完成配置；先写入删除接口的授权撤销凭据，再启用 Apple 提供器。JWT 到期为 **2027-04-15 15:44 UTC**，需提前重跑相同任务更新。日志和产物只有脱敏状态，不含私钥或 JWT。
- 15:45 UTC 公开 Auth settings 已实际返回 Apple 开启、Google/Azure 关闭。随后实测 PKCE 授权入口返回 HTTP 302，目标为 Apple 授权主机，Services ID 为 `com.limushu.hm.auth`，服务器回调与本项目一致；未提交用户凭据、未完成 Apple 用户登录。

Apple 的服务端配置与授权入口检查通过，不等于真实注册、登录、绑定或删除已验收；Google/Azure 仍未配置，云同步未开放。

`node scripts/check-identity-project.mjs` 输出公开连接、提供器开关、凭据是否存在、目录权限和认证路由的脱敏状态，不输出 key、提供器密钥或管理令牌。权限查询只读 PostgreSQL 系统目录，不读案件或账号行。提供器 OAuth 密钥仍应放在 Supabase 控制台，管理令牌放 GitHub Secrets，不发送到聊天。

## 每日待办短信

Windows 的「定时任务」通过已登录的案笺账号申请验证码。托管函数验证用户身份后调用短信服务。腾讯云签名、模板和密钥配置在 Supabase Edge Function Secrets 中，客户端只持有账号登录及脱敏收件信息。

| 服务端配置 | 用途 |
| --- | --- |
| `TENCENT_SMS_SECRET_ID`、`TENCENT_SMS_SECRET_KEY` | 短信服务凭据，需能发送并按手机号查询送达回执 |
| `TENCENT_SMS_APP_ID`、`TENCENT_SMS_SIGN` | 已开通的国内短信应用及已审核签名 |
| `TENCENT_SMS_OTP_TEMPLATE` | 已审核验证码模板，一个参数为六位验证码，有效五分钟 |
| `TENCENT_SMS_DIGEST_TEMPLATE` | 已审核通知模板，四个数依次为逾期、今日到期、以后到期、未定日期 |
| `DIGEST_SMS_OTP_SECRET` | 正式部署首次生成 32 字节随机密钥，用于验证和频率限制；重跑部署复用既有密钥 |
| `TENCENT_SMS_REGION` | 可选，默认广州区域 |

通过仓库的 Hosted identity preparation 工作流应用迁移并部署函数。收件测试使用自愿试点账号和号码，记录版本、执行时间、手机实际收到验证码和摘要、运营商回执及暂停后的结果。验收记录只写脱敏结果。通道受理后等待运营商回执；丢失响应时按原任务核对，通道明确限流才会重试提交。服务端以账号和执行日去重，多设备不会为同一天重复发摘要。

若登录域名无法解析，先从 `main` 运行上述工作流查看 Supabase 的项目状态。确认原项目暂停时可勾选 `resume_paused` 恢复同一项目。服务恢复后，检查输出中缺少的短信配置名称，再核对模板审核和手机收件。

相关资料见[短信发送接口](https://cloud.tencent.com/document/api/382/55981)和[送达状态查询接口](https://cloud.tencent.com/document/api/382/55976)。

## 案笺公众号微信提醒

此节供后续开启公众号服务时使用。Windows 1.10.23 采用本机个人微信直连，用户在「定时任务 → 个人微信提醒」扫码，无需配置以下公众号密钥。

在「定时任务」登录案笺并选择「订阅微信提醒」，用自己的微信扫描五分钟有效的二维码，在案笺公众号发送屏幕上的六位码。首页显示本机同步时间和微信回执。开关和时间使用订阅设备上的每日计划。用户可以在任一已登录的设备退订，或在微信取消关注。

订阅设备同步各日期的待办数量、未定日期数量、此前逾期总数和时区。数据库按用户和当地日期安排一次发送。电脑关闭时，服务端仍能把昨天到期的待办计入今天的逾期项。其他设备可以查看状态。更换提供数据的设备时，在新设备上退订并重新扫码。账号删除会清除对应订阅、数量快照和投递记录。

运营人员通过正式 Hosted identity preparation 流程部署数据库、微信函数和每分钟的调度。部署不会打开收件入口。在微信开发者平台找到案笺的「消息与事件推送」，选安全模式及 XML，服务器地址为生产项目的 `https://<项目编号>.supabase.co/functions/v1/digest-wechat/callback`。Token 和 EncodingAESKey 与服务端配置完全一致。使用微信的 URL 验证工具核对回显，再用真实扫码事件检查签名、解密与确认。接口如要求 IP 白名单，填该部署实际使用的固定出站 IP。[微信消息与事件推送](https://developers.weixin.qq.com/doc/oplatform/developers/dev/push/) · [定时调用 Edge Functions](https://supabase.com/docs/guides/functions/schedule-functions)

| 服务端配置 | 运营用途 |
| --- | --- |
| `DIGEST_WECHAT_APP_ID`、`DIGEST_WECHAT_APP_SECRET` | 案笺服务号的开发者标识和密钥 |
| `DIGEST_WECHAT_CALLBACK_TOKEN`、`DIGEST_WECHAT_ENCODING_KEY` | 对应微信后台的 Token 及 43 字符 EncodingAESKey，供校验与解密 |
| `DIGEST_WECHAT_TEMPLATE_ID`、`DIGEST_WECHAT_COUNT_FIELDS` | 选用获准用于该业务的模板，按逾期、今日、以后、未定日期顺序配置四个实际字段名，以英文逗号分隔 |
| `DIGEST_WECHAT_PILOT_USERS` | 真实收件验收期间只允许列出的案笺账号扫码及收件。用逗号分隔账号 UUID，保存在服务端 |
| `DIGEST_WECHAT_ENABLED` | 真实收件验收通过后设为 `true`，向所有用户开放自助订阅。默认关闭 |

验收时两名愿意参加的用户各自建立不同数量的虚构待办，分别扫码并确认。记录各自设定的时间、两台手机的实际收件与案笺显示的回执。再次运行应保持每人当天一条。让一人取消关注、另一人保持订阅，隔日核对两端结果。真实用户、密钥、完整 OpenID 和案件资料不写入发布记录。
