$version: "2"

namespace dev.captureledger

use aws.protocols#restJson1

/// capture-ledger の HTTP API。配備によって利用できる操作が異なります。
@restJson1
@title("capture-ledger")
service CaptureLedger {
    version: "1"
    operations: [
        GetHealth
        GetMe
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
