$version: "2"

namespace dev.captureledger

structure ListChangesRunsItemPrev {
    @required
    crawlId: String

    @required
    @nullable
    startedAt: String

    @required
    @nullable
    scheduledFor: String
}

structure ListChangesRunsItem {
    @required
    crawlId: String

    @required
    scheduleId: String

    @required
    @nullable
    scheduleName: String

    @required
    startedAt: String

    @required
    @nullable
    scheduledFor: String

    @required
    @nullable
    prev: ListChangesRunsItemPrev

    @required
    state: String

    @required
    pagesCompared: Double

    @required
    pagesChanged: Double

    @required
    @nullable
    significance: String

    @required
    @nullable
    headline: String

    @required
    @nullable
    error: String

    @required
    restricted: Boolean
}

list ListChangesRuns {
    member: ListChangesRunsItem
}

structure GetCrawlChangesSummary {
    @required
    evidence: Boolean

    @required
    model: String

    @required
    promptVersion: String

    @required
    usd: Double
}

list GetCrawlChangesPagesItemHunks {
    member: Strings
}

structure GetCrawlChangesPagesItemQuotesItem {
    @required
    text: String

    @required
    verified: Boolean
}

list GetCrawlChangesPagesItemQuotes {
    member: GetCrawlChangesPagesItemQuotesItem
}

structure GetCrawlChangesPagesItemBefore {
    @required
    archiveId: String

    @required
    objectKey: String

    @required
    sourceUrl: String

    @required
    capturedAt: String

    @required
    @nullable
    browserhiveVersion: String
}

structure GetCrawlChangesPagesItem {
    @required
    url: String

    @required
    @nullable
    stage: String

    @required
    state: String

    @required
    added: Double

    @required
    removed: Double

    @required
    hunks: GetCrawlChangesPagesItemHunks

    @required
    @nullable
    significance: String

    @required
    @nullable
    headline: String

    @required
    quotes: GetCrawlChangesPagesItemQuotes

    @required
    @nullable
    before: GetCrawlChangesPagesItemBefore

    @required
    @nullable
    after: GetCrawlChangesPagesItemBefore
}

list GetCrawlChangesPages {
    member: GetCrawlChangesPagesItem
}

structure GetCrawlChangesUnchangedItem {
    @required
    url: String

    @required
    @nullable
    stage: String

    @required
    before: GetCrawlChangesPagesItemBefore

    @required
    after: GetCrawlChangesPagesItemBefore
}

list GetCrawlChangesUnchanged {
    member: GetCrawlChangesUnchangedItem
}

union StartCrawlRulesItem {
    @length(min: 1, max: 2048)
    follow: String

    @length(min: 1, max: 2048)
    capture: String

    @length(min: 1, max: 2048)
    skip: String
}

list StartCrawlRules {
    member: StartCrawlRulesItem
}

map StartCrawlVariables {
    key: String
    value: String
}

enum StartCrawlScriptsItemInlinePhase {
    BEHAVIOR = "behavior"
    PRELOAD = "preload"
}

enum StartCrawlScriptsItemInlineParamsItemKind {
    VARIABLE = "variable"
    SECRET = "secret"
}

enum StartCrawlScriptsItemInlineParamsItemArchive {
    KEEP = "keep"
}

structure StartCrawlScriptsItemInlineParamsItem {
    @required
    @pattern("^[a-z][a-z0-9_]*$")
    @length(max: 64)
    name: String

    @required
    kind: StartCrawlScriptsItemInlineParamsItemKind

    required: Boolean

    summary: String

    archive: StartCrawlScriptsItemInlineParamsItemArchive
}

list StartCrawlScriptsItemInlineParams {
    member: StartCrawlScriptsItemInlineParamsItem
}

structure StartCrawlScriptsItemInline {
    @required
    @pattern("^[a-z][a-z0-9-]*$")
    @length(max: 57)
    name: String

    @required
    phase: StartCrawlScriptsItemInlinePhase

    @required
    @length(min: 1)
    source: String

    @length(max: 32)
    params: StartCrawlScriptsItemInlineParams

    /// `digest` なら、コードと名前をアーカイブに残さず、別名と指紋だけを残します。省けば残します。
    archive: StartCrawlScriptsItemInlineArchive
}

enum StartCrawlScriptsItemInlineArchive {
    DIGEST = "digest"
}

union StartCrawlScriptsItem {
    @length(min: 1)
    catalog: String

    inline: StartCrawlScriptsItemInline
}

list StartCrawlScripts {
    member: StartCrawlScriptsItem
}

enum ListCrawlsState {
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
}

structure ListCrawlsCrawlsItemSchedule {
    @required
    id: String

    @required
    name: String
}

structure ListCrawlsCrawlsItemLastJob {
    @required
    id: String

    @required
    @nullable
    depth: Double
}

structure ListCrawlsCrawlsItemDispatch {
    @required
    depth: Double

    @required
    state: String

    @required
    attempts: Double

    @required
    @nullable
    lastError: String
}

structure ListCrawlsCrawlsItemReplayBundle {
    @required
    @nullable
    key: String

    @required
    @nullable
    rev: Double

    @required
    @nullable
    pages: Double

    @required
    @nullable
    builtAt: String

    @required
    @nullable
    error: String

    @required
    @nullable
    signedRev: Double

    @required
    @nullable
    digestKey: String

    @required
    @nullable
    signError: String
}

structure ListCrawlsCrawlsItem {
    @required
    @nullable
    schedule: ListCrawlsCrawlsItemSchedule

    @required
    @nullable
    scheduledFor: String

    @required
    scheduleMissed: Double

    @required
    @nullable
    runRequestedBy: String

    @required
    @nullable
    runRequestedByName: String

    @required
    orgId: String

    @required
    startedAt: String

    @required
    @nullable
    finishedAt: String

    @required
    maxDepth: Double

    @required
    pagesDiscovered: Double

    @required
    linksRecorded: Boolean

    @required
    pagesCaptured: Double

    @required
    pagesFailed: Double

    @required
    @nullable
    error: String

    @required
    @nullable
    errorKey: String

    @required
    @nullable
    errorParams: Document

    @required
    waczCount: Double

    @required
    @nullable
    lastJob: ListCrawlsCrawlsItemLastJob

    @required
    @nullable
    dispatch: ListCrawlsCrawlsItemDispatch

    @required
    @nullable
    replayBundle: ListCrawlsCrawlsItemReplayBundle

    @required
    @nullable
    requestedByName: String

    @required
    @nullable
    requestedClient: String

    @required
    @nullable
    requestedSessionName: String

    @required
    crawlId: String

    @required
    state: String

    @required
    @nullable
    stopReason: String

    @required
    seeds: Strings

    /// 走らせた登録済みの capture scripts の id。走った順で、このクロール専用の script は含みません。
    @required
    scriptIds: Strings

    @required
    requestedBy: String
}

list ListCrawlsCrawls {
    member: ListCrawlsCrawlsItem
}

structure GetCrawlFailuresItem {
    @required
    page: String

    @required
    url: String

    @required
    depth: Double

    @required
    @nullable
    reason: String
}

list GetCrawlFailures {
    member: GetCrawlFailuresItem
}

structure GetCrawlSecretsItemRotated {
    @required
    depth: Double

    @required
    @nullable
    editedAt: String
}

structure GetCrawlSecretsItem {
    @required
    name: String

    @required
    path: String

    @required
    @nullable
    editedAt: String

    @required
    @nullable
    rotated: GetCrawlSecretsItemRotated

    @required
    @nullable
    archive: String
}

list GetCrawlSecrets {
    member: GetCrawlSecretsItem
}

structure GetCrawlScriptsItemInline {
    @required
    name: String

    @required
    phase: String

    @required
    bytes: Double
}

structure GetCrawlScriptsItemCompiledWith {
    @required
    typescript: String

    @required
    hostTypes: String
}

structure GetCrawlScriptsItem {
    inline: GetCrawlScriptsItemInline

    @required
    id: String

    @required
    version: Double

    @required
    phase: String

    @required
    sha256: String

    @required
    sites: Strings

    @required
    @nullable
    jsSha256: String

    @required
    @nullable
    compiledWith: GetCrawlScriptsItemCompiledWith

    /// アーカイブに残る物。`source` はコードと名前、`digest` は別名と指紋だけ。
    @required
    archive: String

    /// 隠した capture script の、アーカイブに残る名前。隠していなければ null。
    @required
    @nullable
    alias: String
}

list GetCrawlScripts {
    member: GetCrawlScriptsItem
}

structure GetCrawlRulesItem {
    follow: String
    capture: String
    skip: String
}

list GetCrawlRules {
    member: GetCrawlRulesItem
}

structure GetDiagnosticsDiagnosticsItem {
    line: Double

    col: Double

    @required
    code: String

    @required
    message: String

    script: String

    file: String
}

list GetDiagnosticsDiagnostics {
    member: GetDiagnosticsDiagnosticsItem
}

structure ListPagesPagesItemLogCounts {
    @required
    debug: Double

    @required
    info: Double

    @required
    warn: Double

    @required
    error: Double

    @required
    dropped: Double
}

@documentation("robots.txt の当たった行。line が -1 なら、断られたが当たった行が無い (robots.txt と scheme の違う URL) ので、rule・groupLine・agents は null。")
structure RobotsMatch {
    @documentation("当たった行の番号 (1 から数えた物理の行)。-1 は当たった行が無い。")
    @required
    line: Double

    @documentation("その行の字。")
    @required
    @nullable
    rule: String

    @documentation("組の頭の User-agent の行の番号。")
    @required
    @nullable
    groupLine: Double

    @documentation("組の User-agent の行の字。2 行以上は改行で継ぐ。")
    @required
    @nullable
    agents: String

    @documentation("照らした名 (BrowserHive か *)。")
    @required
    @nullable
    token: String

    @documentation("その行を読んだ本文の sha256。GetRobotsTxt で全文を読める。本文の無い読みは null。")
    @required
    @nullable
    bodySha256: String
}

structure ListPagesPagesItemScreenshot {
    @required
    stage: String

    bytes: Double

    skipped: String

    problem: String
}

structure ListPagesPagesItem {
    @required
    id: String

    @required
    url: String

    @required
    depth: Double

    @required
    state: String

    @required
    @nullable
    reason: String

    @required
    @nullable
    taskId: String

    @required
    @nullable
    archiveId: String

    @required
    @nullable
    capturedAt: String

    @required
    @nullable
    bundledRev: Double

    @required
    @nullable
    logCounts: ListPagesPagesItemLogCounts

    @required
    @nullable
    robotsExemptionId: String

    @documentation("robots.txt で見送ったか、例外の行で外したページの当たった行。このバージョンより前の記録と、robots.txt と関わらないページは null。")
    @required
    @nullable
    robotsMatch: RobotsMatch

    @required
    @nullable
    screenshot: ListPagesPagesItemScreenshot

    @documentation("再生の確かめの状態と判定。確かめない配備、決めた時刻より前に撮った物、頼んだ記録の無い物、閲覧権限のない物は null。ページの一覧だけに付く (GetPageLog の page には無い)。")
    @nullable
    fidelity: FidelitySummary
}

list ListPagesPages {
    member: ListPagesPagesItem
}

structure GetPageLogLogLinesItem {
    @required
    at: String

    @required
    ms: Double

    dpr: Double

    @required
    source: String

    script: String

    @required
    level: String

    @required
    msg: String

    data: Document

    truncated: Boolean
}

list GetPageLogLogLines {
    member: GetPageLogLogLinesItem
}

structure GetPageLogLogCounts {
    @required
    debug: Double

    @required
    info: Double

    @required
    warn: Double

    @required
    error: Double
}

structure GetPageLogLog {
    @required
    lines: GetPageLogLogLines

    @required
    counts: GetPageLogLogCounts

    @required
    dropped: Double
}

structure FixInlineScriptEditsItem {
    @required
    from: Double

    @required
    to: Double

    @required
    before: Strings

    @required
    after: Strings
}

list FixInlineScriptEdits {
    member: FixInlineScriptEditsItem
}

structure FixInlineScriptNotesItem {
    @required
    code: String

    @required
    line: Double

    @required
    why: String
}

list FixInlineScriptNotes {
    member: FixInlineScriptNotesItem
}

structure FixInlineScriptUsage {
    @required
    inputTokens: Double

    @required
    outputTokens: Double

    @required
    cacheReadTokens: Double

    @required
    cacheWriteTokens: Double

    @required
    usd: Double
}

structure GetCrawlDecisionsDecisionsItem {
    @required
    depth: Double

    @required
    rule: Double

    @required
    action: String

    @required
    hostname: String

    @required
    links: Double

    @required
    samples: Strings
}

list GetCrawlDecisionsDecisions {
    member: GetCrawlDecisionsDecisionsItem
}

structure GetCrawlDecisionsRobotsItem {
    @required
    hostname: String

    @required
    pages: Double

    @required
    limited: Double

    @required
    samples: Strings

    @documentation("当たった行ごとの数。pages の和は束の pages と同じ。")
    @required
    lines: GetCrawlDecisionsRobotsLines
}

@documentation("robots.txt の当たった行 1 つと、その行で見送ったか外したページの数。line の null はこのバージョンより前の記録、-1 は当たった行が無い。どちらも rule・groupLine・agents は null。")
structure GetCrawlDecisionsRobotsLinesItem {
    @required
    @nullable
    line: Double

    @required
    @nullable
    rule: String

    @required
    @nullable
    groupLine: Double

    @required
    @nullable
    agents: String

    @required
    @nullable
    token: String

    @documentation("その行を読んだ本文の sha256。GetRobotsTxt で全文を読める。本文の無い読みは null。")
    @required
    @nullable
    bodySha256: String

    @required
    pages: Double

    @required
    samples: Strings
}

list GetCrawlDecisionsRobotsLines {
    member: GetCrawlDecisionsRobotsLinesItem
}

enum CrawlRobotsOutcome {
    FETCHED = "fetched"
    MISSING = "missing"
    SERVER_ERROR = "server-error"
    UNREACHABLE = "unreachable"
    NOT_READ = "not-read"
}

@documentation("段とホストごとに robots.txt を読んだ結果。missing は 4xx (RFC 9309 では制限なし)、server-error は 5xx、unreachable は届かない (時間切れ・接続の失敗)、not-read は respect_robots が偽で読まなかった。")
structure GetCrawlDecisionsRobotsFetchesItem {
    @required
    depth: Double

    @required
    hostname: String

    @required
    origin: String

    @required
    outcome: CrawlRobotsOutcome

    @required
    @nullable
    httpStatus: Double

    @required
    @nullable
    fetchedAt: String

    @required
    userAgent: String

    @required
    token: String

    @documentation("撮った時の本文の sha256。fetched の時だけで、本文を残せなかった時と v0.137.0 より前は null。")
    @required
    @nullable
    bodySha256: String

    @documentation("取った本文の、切る前のバイトの大きさ。")
    @required
    @nullable
    bodyBytes: Double

    @documentation("500 KiB で切ったか。")
    @required
    @nullable
    truncated: Boolean
}

list GetCrawlDecisionsRobotsFetches {
    member: GetCrawlDecisionsRobotsFetchesItem
}

list GetCrawlDecisionsRobots {
    member: GetCrawlDecisionsRobotsItem
}

structure GetCrawlDecisionsRobotsOverriddenItem {
    @required
    exemptionId: String

    @required
    hostname: String

    @required
    pages: Double

    @required
    failed: Double

    @required
    samples: Strings

    @documentation("外した行ごとの数。pages と failed の和は、行の pages の和と同じ。")
    @required
    lines: GetCrawlDecisionsRobotsLines
}

list GetCrawlDecisionsRobotsOverridden {
    member: GetCrawlDecisionsRobotsOverriddenItem
}

structure GetLinkGraphSummary {
    @required
    failed: Double

    @required
    pending: Double

    @required
    captured: Double

    @required
    skipped: Double

    @required
    maxPages: Double

    @required
    maxDepth: Double

    @required
    closed: Double

    @required
    skip: Double

    @required
    nofollow: Double

    @required
    hosts: Double
}

structure GetLinkGraphPagesItemOut {
    @required
    maxDepth: Double

    @required
    maxPages: Double

    @required
    skip: Double

    @required
    followed: Double

    @required
    known: Double

    @required
    closed: Double

    @required
    nofollow: Double
}

structure GetLinkGraphPagesItem {
    @required
    id: String

    @required
    @nullable
    parent: String

    @required
    depth: Double

    @required
    url: String

    @required
    @nullable
    title: String

    @required
    state: String

    @required
    @nullable
    reason: String

    @required
    @nullable
    out: GetLinkGraphPagesItemOut

    @required
    @nullable
    in: Double
}

list GetLinkGraphPages {
    member: GetLinkGraphPagesItem
}

structure GetLinkGraphBundlesItem {
    @required
    from: String

    @required
    outcome: String

    @required
    urls: Double
}

list GetLinkGraphBundles {
    member: GetLinkGraphBundlesItem
}

structure GetLinkGraphHostsItem {
    @required
    hostname: String

    @required
    urls: Double
}

list GetLinkGraphHosts {
    member: GetLinkGraphHostsItem
}

structure GetPageLinksOutItem {
    @required
    seq: Double

    @required
    url: String

    @required
    text: String

    @required
    @nullable
    rule: Double

    @required
    outcome: String

    @required
    @nullable
    to: String
}

list GetPageLinksOut {
    member: GetPageLinksOutItem
}

structure GetPageLinksInItem {
    @required
    from: String

    @required
    text: String
}

list GetPageLinksIn {
    member: GetPageLinksInItem
}

enum ListDecisionsAction {
    FOLLOW = "follow"
    CAPTURE = "capture"
    SKIP = "skip"
}

structure ListDecisionsDecisionsItem {
    @required
    crawlId: String

    @required
    startedAt: String

    @required
    seeds: Strings

    @required
    rule: Double

    @required
    action: String

    @required
    @nullable
    pattern: String

    @required
    hostname: String

    @required
    links: Double
}

list ListDecisionsDecisions {
    member: ListDecisionsDecisionsItem
}

structure CheckCrawlRulesSeedsItem {
    @required
    url: String

    @required
    valid: Boolean

    site: String

    followed: Boolean
}

list CheckCrawlRulesSeeds {
    member: CheckCrawlRulesSeedsItem
}

structure CheckCrawlRulesRulesItem {
    coveredBy: Double

    @required
    rule: Double

    @required
    action: String

    @required
    kind: String

    @required
    pattern: String
}

list CheckCrawlRulesRules {
    member: CheckCrawlRulesRulesItem
}

structure ReportLevelCompiledScriptsItem {
    @required
    @length(min: 1)
    id: String

    @required
    @range(min: 1)
    version: Long

    @required
    @pattern("^[0-9a-f]{64}$")
    sha256: String
}

list ReportLevelCompiledScripts {
    member: ReportLevelCompiledScriptsItem
}

structure ReportLevelCompiled {
    @required
    @length(min: 1)
    typescript: String

    @required
    @length(min: 1)
    hostTypes: String

    @required
    scripts: ReportLevelCompiledScripts
}

enum ReportLevelResultsItemStatus {
    CAPTURED = "captured"
    FAILED = "failed"
    SKIPPED = "skipped"
}

structure ReportLevelResultsItem {
    @required
    @length(min: 1)
    url: String

    @required
    status: ReportLevelResultsItemStatus

    skipReason: String

    @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
    taskId: String

    correlationId: String

    @documentation("RFC 3339 形式の日時。")
    submittedAt: String

    @documentation("RFC 3339 形式の日時。")
    finishedAt: String

    linksLocation: String

    @pattern("^[1-9][0-9]{0,17}$")
    robotsExemptionId: String

    @documentation("robots.txt で見送ったか外したページの、当たった行の番号。-1 は断られたが当たった行が無い。0 は無い。正の数なら、段の robots のそのホストの lines に同じ行が要る。")
    @range(min: -1)
    robotsLine: Long

    @length(min: 1)
    manifestLocation: String

    @length(min: 1)
    manifestError: String
}

list ReportLevelResults {
    member: ReportLevelResultsItem
}

structure ReportLevelRobotsLinesItem {
    @required
    @range(min: 1)
    line: Long

    @documentation("その行の字。NUL (U+0000) は持てない。")
    @required
    @length(min: 1, max: 1024)
    @pattern("^[^\\u0000]*$")
    rule: String

    @documentation("組の頭の User-agent の行の番号。line より前。")
    @required
    @range(min: 1)
    groupLine: Long

    @documentation("組の User-agent の行の字。2 行以上は改行で継ぐ。NUL (U+0000) は持てない。")
    @required
    @length(min: 1, max: 1024)
    @pattern("^[^\\u0000]*$")
    agents: String
}

list ReportLevelRobotsLines {
    member: ReportLevelRobotsLinesItem
}

@documentation("段とホストごとに robots.txt を読んだ結果と、当たった行。httpStatus は fetched・missing・server-error の時だけ、fetchedAt は not-read の時だけ書かない。")
structure ReportLevelRobotsItem {
    @documentation("ページの URL の host と同じ形 (port 付き)。")
    @required
    @length(min: 1)
    host: String

    @documentation("読んだ robots.txt の scheme と host。")
    @required
    @length(min: 1)
    origin: String

    @required
    outcome: CrawlRobotsOutcome

    @range(min: 100, max: 599)
    httpStatus: Long

    @documentation("RFC 3339 形式の日時。")
    fetchedAt: String

    @required
    userAgent: String

    @required
    @length(min: 1)
    token: String

    lines: ReportLevelRobotsLines

    @documentation("撮った時の本文の sha256。fetched の時だけ。先に PutRobotsTxt で置いた本文を指す。")
    @pattern("^[0-9a-f]{64}$")
    bodySha256: String

    @documentation("取った本文の、切る前のバイトの大きさ。fetched の時だけ。")
    @range(min: 0, max: 2147483647)
    bodyBytes: Long

    @documentation("500 KiB で切ったか。fetched の時だけ。")
    truncated: Boolean
}

list ReportLevelRobots {
    member: ReportLevelRobotsItem
}

structure ReportLevelNextItem {
    @required
    url: String

    @required
    host: String

    @required
    depth: Double
}

list ReportLevelNext {
    member: ReportLevelNextItem
}

structure GetHistoryArchivesItemOrigin {
    @required
    kind: String

    @required
    @nullable
    scheduleId: String

    @required
    @nullable
    scheduleName: String
}

structure GetHistoryArchivesItemText {
    @required
    @nullable
    stage: String

    @required
    @nullable
    sha256: String

    @required
    @nullable
    chars: Double
}

structure GetHistoryArchivesItem {
    @required
    id: String

    @required
    capturedAt: String

    @required
    objectKey: String

    @required
    @nullable
    crawlId: String

    @required
    origin: GetHistoryArchivesItemOrigin

    @required
    @nullable
    recipeSha256: String

    @required
    @nullable
    browserhiveVersion: String

    @required
    @nullable
    text: GetHistoryArchivesItemText

    @required
    @nullable
    notComparable: String
}

list GetHistoryArchives {
    member: GetHistoryArchivesItem
}

structure CompareArchivesBefore {
    @required
    archiveId: String

    @required
    objectKey: String

    @required
    sourceUrl: String

    @required
    capturedAt: String

    @required
    @nullable
    browserhiveVersion: String

    @required
    @nullable
    stage: String
}

structure ListExemptionsExemptionsItem {
    @required
    usedLast24h: Double

    @required
    id: String

    @required
    orgId: String

    @required
    host: String

    @required
    pathPattern: String

    @required
    scope: String

    @required
    appliesTo: String

    @required
    userAgent: String

    @required
    reason: String

    @required
    dailyLimit: Double

    @required
    linkLimit: Double

    @required
    createdBy: String

    @required
    @nullable
    createdByName: String

    @required
    createdAt: String

    @required
    expiresAt: String

    @required
    @nullable
    revokedAt: String

    @required
    @nullable
    revokedBy: String

    @required
    @nullable
    revokedByName: String

    @required
    state: String
}

list ListExemptionsExemptions {
    member: ListExemptionsExemptionsItem
}

enum CreateExemptionScope {
    SEEDS = "seeds"
    LINKS = "links"
}

enum CreateExemptionAppliesTo {
    ALL = "all"
    HUMAN = "human"
}

structure ListArchivesArchivesItem {
    @required
    id: String

    @required
    taskId: String

    @required
    sourceUrl: String

    @required
    labels: Strings

    @required
    @nullable
    waczComplete: Boolean

    @required
    capturedAt: String

    @required
    objectKey: String

    @required
    @nullable
    screenshot: ListPagesPagesItemScreenshot

    @documentation("再生の確かめの状態と判定。確かめない配備、決めた時刻より前に撮った物、頼んだ記録の無い物、閲覧権限のない物は null。")
    @required
    @nullable
    fidelity: FidelitySummary
}

list ListArchivesArchives {
    member: ListArchivesArchivesItem
}

structure ListArchivesNext {
    @required
    before: String

    @required
    beforeId: String
}

enum ListArchivesComplete {
    YES = "yes"
    NO = "no"
    UNKNOWN = "unknown"
}

enum GetScreenshotStage {
    AFTER_LOAD = "after-load"
    AFTER_CAPTURE_SCRIPTS = "after-capture-scripts"
}

@mediaType("image/webp")
blob WebP

@documentation("撮った時の robots.txt の本文。判定に使った字 (UTF-8 で 512,000 バイトまで)。")
@mediaType("text/plain")
string RobotsTxt

structure ScheduledCrawl {
    /// 起点の HTTP または HTTPS URL。
    @required
    @length(min: 1)
    seeds: SeedUrls

    @length(min: 1, max: 32)
    rules: StartCrawlRules

    /// 最大深さ。既定は 2。
    @range(min: 0, max: 10)
    maxDepth: Long

    /// 既定は 30 と起点数の大きい方。
    @range(min: 1, max: 10000)
    maxPages: Long

    /// 同じホストへの待ち時間。既定は 2000 ミリ秒。
    @range(min: 0, max: 600000)
    perHostDelayMs: Long

    /// 並列に処理するホスト数。既定は 4。
    @range(min: 1, max: 32)
    hostParallelism: Long

    @length(max: 512)
    userAgent: String

    recordRandom: Boolean

    /// 最大32個。名前は英小文字で始まる英小文字、数字、下線の64文字以内。値は4096文字以内。
    @length(max: 32)
    variables: StartCrawlVariables

    scripts: StartCrawlScripts
}

structure CreateScheduleBlockedBy {
    @required
    crawlId: String

    @required
    startedAt: String
}

structure CreateScheduleScriptsItem {
    @required
    id: String

    @required
    version: Double

    @required
    @nullable
    latest: Double
}

list CreateScheduleScripts {
    member: CreateScheduleScriptsItem
}

structure CreateScheduleRecentRunsItemChange {
    @required
    state: String

    @required
    pagesCompared: Double

    @required
    pagesChanged: Double

    @required
    @nullable
    significance: String

    @required
    @nullable
    headline: String
}

structure CreateScheduleRecentRunsItem {
    @required
    @nullable
    error: String

    @required
    crawlId: String

    @required
    state: String

    @required
    @nullable
    scheduledFor: String

    @required
    startedAt: String

    @required
    @nullable
    finishedAt: String

    @required
    scheduleMissed: Double

    @required
    @nullable
    runRequestedByName: String

    @required
    pagesCaptured: Double

    @required
    pagesFailed: Double

    @required
    @nullable
    errorKey: String

    @required
    @nullable
    errorParams: Document

    @required
    @nullable
    change: CreateScheduleRecentRunsItemChange
}

list CreateScheduleRecentRuns {
    member: CreateScheduleRecentRunsItem
}

structure ListSchedulesSchedulesItem {
    @required
    id: String

    @required
    name: String

    @required
    orgId: String

    @required
    cron: String

    @required
    timezone: String

    @required
    enabled: Boolean

    @required
    health: String

    @required
    @nullable
    blockedBy: CreateScheduleBlockedBy

    @required
    nextRunAt: String

    @required
    @nullable
    runRequestedAt: String

    @required
    @nullable
    runRequestedBy: String

    @required
    @nullable
    runRequestedByName: String

    @required
    seeds: Strings

    @required
    maxDepth: Double

    @required
    maxPages: Double

    @required
    scripts: CreateScheduleScripts

    @required
    outdated: Boolean

    @required
    pinnedAt: String

    @required
    createdBy: String

    @required
    @nullable
    createdByName: String

    @required
    createdAt: String

    @required
    recentRuns: CreateScheduleRecentRuns
}

list ListSchedulesSchedules {
    member: ListSchedulesSchedulesItem
}

list ListScriptsScriptsItemParamsItemSchemaEnum {
    member: Document
}

structure ListScriptsScriptsItemParamsItemSchema {
    @required
    type: String

    minLength: Double

    maxLength: Double

    enum: ListScriptsScriptsItemParamsItemSchemaEnum
}

structure ListScriptsScriptsItemParamsItem {
    @required
    name: String

    @required
    kind: String

    @required
    required: Boolean

    summary: String

    schema: ListScriptsScriptsItemParamsItemSchema

    archive: String
}

list ListScriptsScriptsItemParams {
    member: ListScriptsScriptsItemParamsItem
}

structure ListScriptsScriptsItem {
    @required
    id: String

    @required
    version: Double

    @required
    phase: String

    @required
    sha256: String

    @required
    sites: Strings

    @required
    params: ListScriptsScriptsItemParams

    /// アーカイブに残る物。`source` はコードと名前、`digest` は別名と指紋だけ。
    @required
    archive: String

    @required
    enabled: Boolean

    /// 分類の id（capture-scripts の catalog の `category`）。分類の無い物は null です。
    @required
    @nullable
    category: String
}

list ListScriptsScripts {
    member: ListScriptsScriptsItem
}

structure ListScriptVersionsVersionsItem {
    @required
    version: Double

    @required
    phase: String

    @required
    sha256: String

    @required
    sites: Strings

    @required
    params: ListScriptsScriptsItemParams

    /// アーカイブに残る物。`source` はコードと名前、`digest` は別名と指紋だけ。
    @required
    archive: String

    @required
    enabled: Boolean

    @required
    bytes: Double

    @required
    createdAt: String
}

list ListScriptVersionsVersions {
    member: ListScriptVersionsVersionsItem
}

structure GetScriptVersionParamsItemSchema {
    @required
    type: String

    minLength: Double

    maxLength: Double

    enum: Strings
}

structure GetScriptVersionParamsItem {
    @required
    name: String

    @required
    kind: String

    @required
    required: Boolean

    summary: String

    schema: GetScriptVersionParamsItemSchema

    archive: String
}

list GetScriptVersionParams {
    member: GetScriptVersionParamsItem
}

enum CheckScriptPhase {
    PRELOAD = "preload"
    BEHAVIOR = "behavior"
}

structure CheckScriptDiagnosticsItem {
    file: String

    line: Double

    col: Double

    @required
    code: String

    @required
    message: String
}

list CheckScriptDiagnostics {
    member: CheckScriptDiagnosticsItem
}

structure SearchHitsItem {
    highlight: Strings

    @required
    archiveId: String

    @required
    @nullable
    stage: String

    @required
    url: String

    @required
    title: String

    @required
    objectKey: String

    @required
    capturedAt: String

    @required
    textTruncated: Boolean

    @required
    @nullable
    textWithheld: String
}

list SearchHits {
    member: SearchHitsItem
}

structure GetPageTracePage {
    @required
    @nullable
    submittedAt: String

    @required
    @nullable
    finishedAt: String

    @required
    id: String

    @required
    url: String

    @required
    depth: Double

    @required
    state: String

    @required
    @nullable
    reason: String

    @required
    @nullable
    taskId: String

    @required
    @nullable
    archiveId: String

    @required
    @nullable
    capturedAt: String

    @required
    @nullable
    bundledRev: Double

    @required
    @nullable
    logCounts: ListPagesPagesItemLogCounts

    @required
    @nullable
    robotsExemptionId: String

    @documentation("robots.txt で見送ったか、例外の行で外したページの当たった行。このバージョンより前の記録と、robots.txt と関わらないページは null。")
    @required
    @nullable
    robotsMatch: RobotsMatch

    @required
    @nullable
    screenshot: ListPagesPagesItemScreenshot
}

structure GetPageTraceArchive {
    @required
    id: String

    @required
    @nullable
    objectKey: String
}

structure GetPageTraceCaptureRandom {
    @required
    recorded: Boolean

    documents: Double

    draws: Double

    truncated: Boolean

    skipped: String
}

structure GetPageTraceCaptureScreenshotsItem {
    @required
    stage: String

    url: String

    date: String

    record: String

    bytes: Double

    skipped: String
}

list GetPageTraceCaptureScreenshots {
    member: GetPageTraceCaptureScreenshotsItem
}

structure GetPageTraceCaptureDocument {
    url: String
    withheld: String
}

structure GetPageTraceCaptureCompletenessCrashedTargetsItem {
    @required
    type: String

    url: String

    @required
    status: String
}

list GetPageTraceCaptureCompletenessCrashedTargets {
    member: GetPageTraceCaptureCompletenessCrashedTargetsItem
}

structure GetPageTraceCaptureCompleteness {
    bodylessUrls: Strings

    truncatedUrls: Strings

    @required
    complete: Boolean

    uninterceptedUrls: Strings

    crashedTargets: GetPageTraceCaptureCompletenessCrashedTargets

    interruptedUrls: Strings

    evictedUrls: Strings

    unrecordedUrls: Strings
}

structure GetPageTraceCaptureWaczStats {
    @required
    totalRecorded: Double

    @required
    totalBlocked: Double

    @required
    totalSkippedContentType: Double

    @required
    totalTruncatedTooLarge: Double

    @required
    totalTruncatedTaskCap: Double

    @required
    totalFailed: Double

    @required
    totalIncomplete: Double

    @required
    totalBodyBytes: Double

    @required
    totalDenied: Double

    @required
    totalSkippedUrlPolicy: Double

    @required
    totalNotIntercepted: Double

    @required
    totalSkippedSecret: Double
}

structure GetPageTraceCaptureSettleLimits {
    @required
    minMs: Double

    @required
    maxMs: Double

    @required
    quietMs: Double

    @required
    networkConcurrency: Double
}

structure GetPageTraceCaptureSettleNetwork {
    quietAtMs: Double
}

structure GetPageTraceCaptureSettleLoad {
    atMs: Double
}

structure GetPageTraceCaptureSettle {
    @required
    strategy: String

    @required
    endedBy: String

    @required
    waitedMs: Double

    @required
    devicePixelRatio: Double

    @required
    limits: GetPageTraceCaptureSettleLimits

    @required
    network: GetPageTraceCaptureSettleNetwork

    @required
    dom: GetPageTraceCaptureSettleNetwork

    @required
    load: GetPageTraceCaptureSettleLoad

    @required
    cpu: GetPageTraceCaptureSettleNetwork
}

structure GetPageTraceCaptureErrorDetails {
    @required
    type: String

    @required
    message: String

    httpStatusCode: Double

    httpStatusText: String

    timeoutMs: Double

    step: String

    rendererStatus: String
}

structure GetPageTraceCapture {
    @required
    failureScreenshot: Boolean

    random: GetPageTraceCaptureRandom

    screenshots: GetPageTraceCaptureScreenshots

    windowsNotOpened: Double

    document: GetPageTraceCaptureDocument

    completeness: GetPageTraceCaptureCompleteness

    waczStats: GetPageTraceCaptureWaczStats

    settle: GetPageTraceCaptureSettle

    errorDetails: GetPageTraceCaptureErrorDetails

    httpStatusCode: Double

    @required
    status: String

    @required
    timestamp: String

    @required
    captureProcessingTimeMs: Double
}

structure GetPageTraceTraceLinesItemInitiator {
    @required
    type: String

    url: String

    line: Double
}

structure GetPageTraceTraceLinesItemResponse {
    @required
    status: Double

    protocol: String

    fromCache: Boolean
}

structure GetPageTraceTraceLinesItemTiming {
    @required
    dnsMs: Double

    @required
    connectMs: Double

    @required
    tlsMs: Double

    @required
    sendMs: Double

    @required
    waitMs: Double

    @required
    receiveMs: Double
}

structure GetPageTraceTraceLinesItem {
    @required
    kind: String

    @required
    id: String

    @required
    hop: Double

    dpr: Double

    @required
    url: String

    urlCut: Boolean

    @required
    method: String

    resourceType: String

    initiator: GetPageTraceTraceLinesItemInitiator

    @required
    startedAt: String

    @required
    ms: Double

    response: GetPageTraceTraceLinesItemResponse

    timing: GetPageTraceTraceLinesItemTiming

    durationMs: Double

    encodedBytes: Double

    @required
    outcome: String

    error: String

    endUnobservable: Boolean

    record: String
}

list GetPageTraceTraceLines {
    member: GetPageTraceTraceLinesItem
}

structure GetPageTraceTraceCounts {
    @required
    finished: Double

    @required
    redirected: Double

    @required
    failed: Double

    @required
    pending: Double

    @required
    notArchived: Double

    @required
    denied: Double

    @required
    evicted: Double
}

structure GetPageTraceTrace {
    @required
    lines: GetPageTraceTraceLines

    @required
    counts: GetPageTraceTraceCounts

    @required
    dropped: Double
}
