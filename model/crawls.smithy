$version: "2"

namespace dev.captureledger

/// クロールを開始します。組織ごとに同じ鍵と本文で再送すると24時間以内は最初の受付結果を返します。本文が異なると422です。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@http(method: "POST", uri: "/api/crawls", code: 202)
operation StartCrawl {
    input := {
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

        @required
        @httpHeader("Idempotency-Key")
        @pattern("^[!-~]{1,255}$")
        idempotencyKey: String

        @httpHeader("X-Capture-Ledger-Session-Name")
        sessionName: String
    }

    output := {
        @required
        crawlId: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        Conflict
        Unprocessable
        Unavailable
    ]
}

/// クロールを新しい順に一覧します。次のページには最後の startedAt を before に指定します。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/crawls", code: 200)
operation ListCrawls {
    input := {
        @httpQuery("state")
        state: ListCrawlsState

        @httpQuery("before")
        @documentation("RFC 3339 形式の日時。")
        before: String
    }

    output := {
        @required
        crawls: ListCrawlsCrawls
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
    ]
}

/// 起点、適用した規則、進捗と失敗を取得します。シークレットの値は返しません。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}", code: 200)
operation GetCrawl {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        failures: GetCrawlFailures

        @required
        variables: Document

        @required
        secrets: GetCrawlSecrets

        @required
        @nullable
        userAgent: String

        @required
        recordRandom: Boolean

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
        maxDepth: Double

        @required
        maxPages: Double

        @required
        perHostDelayMs: Double

        @required
        hostParallelism: Double

        @required
        startedAt: String

        @required
        @nullable
        finishedAt: String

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
        scripts: GetCrawlScripts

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
        seeds: Strings

        @required
        rules: GetCrawlRules

        @required
        state: String

        @required
        @nullable
        stopReason: String

        @required
        requestedBy: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// クロールに指定したインラインの capture scriptのソースを読みます。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/inline/{name}", code: 200)
operation GetInlineScript {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @httpLabel
        @pattern("^[a-z][a-z0-9-]*$")
        @length(max: 57)
        name: String
    }

    output := {
        @required
        name: String

        @required
        phase: String

        @required
        source: String

        @required
        sha256: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// Capture scripts を型検査して診断を返します。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/diagnostics", code: 200)
operation GetDiagnostics {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        typescript: String

        @required
        diagnostics: GetDiagnosticsDiagnostics

        hostTypes: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        Unavailable
    ]
}

/// ページを行番号順に取得します。次の呼び出しでは next を after に渡します。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/pages", code: 200)
operation ListPages {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @httpQuery("after")
        @pattern("^[0-9]{1,18}$")
        after: String

        @httpQuery("limit")
        @range(min: 1, max: 500)
        limit: Long
    }

    output := {
        @required
        pages: ListPagesPages

        @required
        @nullable
        next: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// ページの実行ログを取得します。ログが無いときは reason を確認してください。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/pages/{page}/log", code: 200)
operation GetPageLog {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @httpLabel
        @pattern("^[0-9]{1,18}$")
        page: String
    }

    output := {
        @required
        page: ListPagesPagesItem

        @required
        @nullable
        log: GetPageLogLog

        @required
        @nullable
        reason: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        UpstreamFailure
    ]
}

/// Claude に型エラーの修正を依頼し、検査に通った案を返します。Claude と費用の記録先が設定された場合に利用できます。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@http(method: "POST", uri: "/api/crawls/{id}/inline/{name}/fix", code: 200)
operation FixInlineScript {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @httpLabel
        @pattern("^[a-z][a-z0-9-]*$")
        @length(max: 57)
        name: String

        @required
        @httpPayload
        body: EmptyObject
    }

    output := {
        @required
        rounds: Double

        @required
        source: String

        @required
        edits: FixInlineScriptEdits

        @required
        notes: FixInlineScriptNotes

        @required
        compiled: GetCrawlScriptsItemCompiledWith

        @required
        usage: FixInlineScriptUsage
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        Conflict
        Unprocessable
        BudgetExceeded
        UpstreamFailure
        Unavailable
    ]
}

/// 撮った時の robots.txt の本文を置きます。実行フローの plan の段が、段の報告より先に送ります。path の sha256 は、本文の字を UTF-8 にしたバイトの物で、合わなければ 400 です。同じ本文がもう在れば何もせず 200 を返します。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@idempotent
@http(method: "PUT", uri: "/api/crawls/{id}/robots-txt/{sha256}", code: 200)
operation PutRobotsTxt {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @httpLabel
        @pattern("^[0-9a-f]{64}$")
        sha256: String

        @required
        @httpPayload
        body: RobotsTxt
    }

    output := {
        @required
        sha256: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        TooLarge
    ]
}

/// 撮った時の robots.txt の本文を取得します。そのクロールが読んだ本文だけを返し、ほかは 404 です。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/robots-txt/{sha256}", code: 200)
operation GetRobotsTxt {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @httpLabel
        @pattern("^[0-9a-f]{64}$")
        sha256: String
    }

    output := {
        @required
        @httpPayload
        body: RobotsTxt
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// 適用した規則とリンクごとの判定を取得します。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/decisions", code: 200)
operation GetCrawlDecisions {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        crawlId: String

        @required
        rules: GetCrawlRules

        @required
        decisions: GetCrawlDecisionsDecisions

        @required
        robots: GetCrawlDecisionsRobots

        @required
        robotsOverridden: GetCrawlDecisionsRobotsOverridden

        @documentation("段とホストごとに robots.txt を読んだ結果。このバージョンより前のクロールは空。")
        @required
        robotsFetches: GetCrawlDecisionsRobotsFetches
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// クロール内のページのつながりを取得します。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/links", code: 200)
operation GetLinkGraph {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        crawlId: String

        @required
        recorded: Boolean

        @required
        @nullable
        summary: GetLinkGraphSummary

        @required
        pages: GetLinkGraphPages

        @required
        bundles: GetLinkGraphBundles

        @required
        hosts: GetLinkGraphHosts

        @required
        cross: GetCrawlChangesPagesItemHunks

        @required
        crossTruncated: Boolean
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// 指定したページから出るリンクと判定を取得します。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/links/{page}", code: 200)
operation GetPageLinks {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @httpLabel
        @pattern("^[0-9]{1,18}$")
        page: String
    }

    output := {
        @required
        out: GetPageLinksOut

        @required
        in: GetPageLinksIn
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// ドメインごとの判定を検索します。上限を超えた場合は truncated が真になります。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/decisions", code: 200)
operation ListDecisions {
    input := {
        @required
        @httpQuery("domain")
        domain: String

        @httpQuery("days")
        @range(min: 1, max: 3650)
        days: Long

        @httpQuery("action")
        action: ListDecisionsAction
    }

    output := {
        @required
        decisions: ListDecisionsDecisions

        @required
        truncated: Boolean
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
    ]
}

/// 起点と規則を実行前に検査します。seed と rule は繰り返し指定できます。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@readonly
@http(method: "GET", uri: "/api/crawl-rules/check", code: 200)
operation CheckCrawlRules {
    input := {
        @httpQuery("seed")
        seed: Strings

        @httpQuery("rule")
        @length(max: 32)
        rule: RuleQueries
    }

    output := {
        @required
        seeds: CheckCrawlRulesSeeds

        @required
        rules: CheckCrawlRulesRules

        @required
        ok: Boolean
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
    ]
}

/// 中身を隠す capture script 1 本の、ページに置く JavaScript を預けます。実行フローが、取り込みを始める前に送ります。同じ物は何度送っても変わりません。終わったクロールは受けません（404）。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@http(method: "POST", uri: "/api/crawls/{id}/hidden-scripts", code: 200)
operation KeepHiddenScript {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        /// アーカイブに残る名前。
        @required
        @pattern("^hidden-[1-9][0-9]*$")
        @length(max: 32)
        alias: String

        /// `source` の UTF-8 の SHA-256。
        @required
        @pattern("^[0-9a-f]{64}$")
        sha256: String

        @required
        @length(min: 1)
        source: String
    }

    output := {
        @required
        alias: String

        @required
        sha256: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        Conflict
    ]
}

/// 実行フローから段の結果を報告し、次の段の起点を受け取ります。段に割り当てられた鍵が必要です。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@http(method: "POST", uri: "/api/crawls/{id}/pages", code: 200)
operation ReportLevel {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @range(min: 0)
        depth: Long

        @required
        compiled: ReportLevelCompiled

        @required
        results: ReportLevelResults

        @documentation("段とホストごとに robots.txt を読んだ結果と、当たった行。書かなくてよい。")
        robots: ReportLevelRobots

        @required
        @httpHeader("Idempotency-Key")
        @pattern("^[!-~]{1,255}$")
        idempotencyKey: String
    }

    output := {
        @required
        next: ReportLevelNext

        @required
        @nullable
        stopReason: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        Conflict
        Unprocessable
        InternalFailure
    ]
}

/// 走行中のクロールを失敗として閉じます。すでに終了していれば closed は偽です。 クロールの webhook を設定した配備で利用できます。
@tags(["クロール"])
@http(method: "POST", uri: "/api/crawls/{id}/failed", code: 200)
operation CloseCrawl {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @length(max: 2000)
        reason: String

        @range(min: 0)
        depth: Long

        /// 失敗した段の鍵。depth と対で指定します。
        @length(min: 1, max: 255)
        levelKey: String
    }

    output := {
        @required
        closed: Boolean
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}
