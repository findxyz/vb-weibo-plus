# Java 质量门禁：Google Style 与 PMD Best Practices

以下命令均在 `backend/java/` 目录运行。

## 门禁一览

`.\mvnw.cmd clean test` 和 `.\mvnw.cmd clean package` 都会依次执行下列检查，任何一项违规都会阻断构建：

| 检查 | 绑定阶段 | 配置 |
|------|----------|------|
| Enforcer | `validate` | 见“构建约束” |
| Spotless | `validate` | google-java-format 2.0.0，AOSP 模式 |
| Checkstyle | `validate` | `config/checkstyle-google.xml` |
| SpotBugs | `process-classes` | spotbugs-maven-plugin 4.10.5.0，`effort=Max`、`threshold=High` |
| PMD | `process-test-classes` | `config/pmd.xml` |
| ArchUnit | `test` | `ArchitectureTest` |

本地快速自检可跳过前端构建和浏览器测试（`quick` profile 不安装 Node／npm，并排除 `ui` 包下的测试，产物输出到 `target/quick`）：

```powershell
.\mvnw.cmd -Pquick clean test
```

## 查看报告

同时生成 Checkstyle 与 PMD 报告、查看全部违规（只生成报告，不作门禁）：

```powershell
.\mvnw.cmd -Pquick checkstyle:checkstyle pmd:pmd
```

报告位于：

- `target/quick/checkstyle-result.xml`、`target/quick/reports/checkstyle.html`
- `target/quick/pmd.xml`、`target/quick/reports/pmd.xhtml`

常规构建时，PMD 直接生成可在浏览器打开的 `reports/pmd.xhtml`，门禁读取 `pmd.xml`。单独执行 PMD 门禁可运行 `.\mvnw.cmd pmd:check`；PMD 已绑定默认生命周期，无需 profile，其类型解析使用编译类路径与已有编译产物。完整编译和测试前需先处理 Checkstyle 违规。

## 构建约束

- Maven Wrapper 固定 Maven 3.9.9。
- `maven-enforcer-plugin` 在 `validate` 阶段要求 JDK 21+、Maven 3.9+，并检查依赖版本收敛、插件版本显式声明和重复类。

## ArchUnit

Java 分层依赖检查随 Maven 测试运行（包括 `quick` 模式），拦截控制器直接依赖 Repository、微博 API 适配层反向依赖 Service 等跨层依赖。控制器、Service 和微博 API 适配层可以使用 `xyz.fz.weibo.exception` 中的共用异常，该包不依赖其他受检层。

单独运行架构测试：

```powershell
.\mvnw.cmd -Pquick -Dtest=ArchitectureTest test
```

## Spotless

格式化生产和测试 Java 源码：

- google-java-format 的 AOSP 模式：基础缩进 4 空格，续行缩进 8 空格，行宽 100 字符；
- 静态导入与普通导入各自按字母排序，静态导入在前，两组之间空一行。

先应用格式，再运行构建前置检查：

```powershell
.\mvnw.cmd spotless:apply validate
```

Spotless 无法自动修复的问题（测试方法命名、注释、格式化后仍超长的行）由 Checkstyle 报出，修正后再次运行上述命令。

## Checkstyle

`config/checkstyle-google.xml` 基于 Checkstyle 14.4.0 官方 Google 配置做了项目适配，并非原样的 Google Java Style：

- 基础缩进 4 空格，续行缩进 8 空格；
- 移除全部 Javadoc 约束和注释排版检查；同时通过 `IllegalTokenText` 禁止任何形式的后端注释（Javadoc、行注释、块注释）；
- `@Test` 等测试方法，以及 `@BeforeEach`／`@AfterEach`／`@BeforeAll`／`@AfterAll` 生命周期方法强制 snake_case，测试辅助方法保持 camelCase；
- Swagger 的 `@Parameter` 禁止设置 `description`，请求参数的用法说明写在 `raws/` 下对应的 HTTP 示例中。

所有构建统一使用此配置，违规级别为 error，确保检查实际阻断构建。

## PMD

- 使用 Maven PMD 插件 3.28.0（内置 PMD 7.17.0），源码按 Java 21 解析。
- 只引用官方分类 `category/java/bestpractices.xml`，仅排除 `UnitTestContainsTooManyAsserts`（允许同一测试验证多个结果），不启用其他分类。
- `config/pmd.xml` 配置断言识别参数，识别 MockMvc 的 `andExpect`、`andExpectAll` 和 Mockito 验证方法。

**局部抑制约定**（不设置全局例外）：

| 场景 | 处理 |
|------|------|
| 必须声明为 Spring `HttpHeaders` 具体类型 | 局部 `@SuppressWarnings("PMD.LooseCoupling")` |
| WebSocket 接收缓冲区需跨分片保存数据 | 字段局部抑制 `AvoidStringBufferField`；完整消息无论解析成功或失败，都在 `finally` 中更换缓冲区，让旧数组可被回收 |
| `LoginApi.qrLogin` 中供截图请求读取的登录状态赋值、浏览器测试启动方法中的回环地址 | 方法级、指定规则的抑制 |

注释已被 Checkstyle 禁止，因此空 catch 必须包含语句（例如 `return;`），不能靠注释通过 `EmptyCatchBlock`。

Best Practices 分类覆盖测试断言、异常处理、资源管理、字符集、未使用代码等检查，扫描告警需结合框架和业务语义复核。

参考：[Google Java Style](https://google.github.io/styleguide/javaguide.html)、[Checkstyle 14.4.0 Google 配置](https://github.com/checkstyle/checkstyle/blob/checkstyle-14.4.0/src/main/resources/google_checks.xml)、[PMD 7.17.0 Best Practices](https://docs.pmd-code.org/pmd-doc-7.17.0/pmd_rules_java_bestpractices.html)。
