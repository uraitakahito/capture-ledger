$version: "2"

namespace dev.captureledger

/// カタログの capture scriptsを一覧します。
@tags(["Capture scripts"])
@readonly
@http(method: "GET", uri: "/api/capture-scripts", code: 200)
operation ListScripts {
    output := {
        @required
        scripts: ListScriptsScripts
    }

    errors: [
        Unauthorized
        Forbidden
    ]
}

/// 指定した capture scriptのバージョンを一覧します。
@tags(["Capture scripts"])
@readonly
@http(method: "GET", uri: "/api/capture-scripts/{id}/versions", code: 200)
operation ListScriptVersions {
    input := {
        @required
        @httpLabel
        @length(min: 1)
        id: String
    }

    output := {
        @required
        id: String

        @required
        versions: ListScriptVersionsVersions
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// 指定したバージョンのソースと宣言を読みます。
@tags(["Capture scripts"])
@readonly
@http(method: "GET", uri: "/api/capture-scripts/{id}/versions/{version}", code: 200)
operation GetScriptVersion {
    input := {
        @required
        @httpLabel
        @length(min: 1)
        id: String

        @required
        @httpLabel
        @range(min: 1)
        version: Long
    }

    output := {
        @required
        source: String

        @required
        options: Document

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
        params: GetScriptVersionParams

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

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// Capture scripts の型検査で利用するホストの型定義を取得します。
@tags(["Capture scripts"])
@readonly
@http(method: "GET", uri: "/api/host-types", code: 200)
operation GetHostTypes {
    output := {
        @required
        version: Double

        @required
        sha256: String

        @required
        createdAt: String

        @required
        source: String

        @required
        bytes: Double
    }

    errors: [
        Unauthorized
        Forbidden
        NotFound
    ]
}

/// インライン TypeScript を検査し、変数の宣言と診断を返します。コンパイルサービスの設定が必要です。
@tags(["Capture scripts"])
@http(method: "POST", uri: "/api/capture-scripts/check", code: 200)
operation CheckScript {
    input := {
        @required
        source: String

        @required
        phase: CheckScriptPhase
    }

    output := {
        @required
        params: GetScriptVersionParams

        @required
        diagnostics: CheckScriptDiagnostics
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        Unavailable
    ]
}
