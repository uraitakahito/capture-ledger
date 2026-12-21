$version: "2"

namespace dev.captureledger

use aws.protocols#restJson1

/// capture-ledger の HTTP API。配備によって利用できる操作が異なります。
/// JWT を使う配備では Authorization: Bearer にアクセストークンを指定します。
/// 開発用ヘッダ認証では X-Capture-Ledger-Subject と X-Capture-Ledger-Organizations を使います。
/// アクセス権がない場合、対象の存在を知らせないため 404 を返す操作があります。
@restJson1
@title("capture-ledger")
service CaptureLedger {
    version: "1"
    operations: [
        GetHealth
        GetMe
        ListChanges
        GetCrawlChanges
        StartCrawl
        ListCrawls
        GetCrawl
        GetInlineScript
        GetDiagnostics
        ListPages
        GetPageLog
        FixInlineScript
        GetCrawlDecisions
        GetLinkGraph
        GetPageLinks
        ListDecisions
        CheckCrawlRules
        ReportLevel
        CloseCrawl
        GetHistory
        CompareArchives
        SummarizeChanges
        SignArchive
        ListArchives
        GetScreenshot
        IndexCrawl
        Search
        GetPageTrace
        GetFailureScreenshot
    ]
}

/// API サーバーが応答するかを調べます。認証は不要です。
@readonly
@tags(["稼働状況"])
@http(method: "GET", uri: "/healthz", code: 200)
operation GetHealth {
    output := {
        @required
        status: HealthStatus
    }
}

enum HealthStatus {
    OK = "ok"
}
