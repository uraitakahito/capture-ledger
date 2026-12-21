$version: "2"

namespace dev.captureledger

/// 認証された呼び出し元の所属と権限を返します。クロールの webhook が無い配備でも使えます。
@readonly
@tags(["利用者"])
@http(method: "GET", uri: "/api/me", code: 200)
operation GetMe {
    output := {
        @required
        subject: String

        @required
        organizations: Strings

        /// クロールを開始できるか。
        @required
        canSubmit: Boolean

        /// 表示名。不明なら null。
        @required
        @nullable
        name: String

        /// アプリクライアント。不明なら null。
        @required
        @nullable
        client: String

        @required
        machine: Boolean

        @required
        robotsExemptions: ExemptionAccess
    }

    errors: [
        Unauthorized
        Forbidden
    ]
}

structure ExemptionAccess {
    @required
    state: AccessState

    /// state が ok の場合だけ、組織ごとの権限を返します。
    organizations: AccessByOrganization
}

enum AccessState {
    OK = "ok"
    UNAVAILABLE = "unavailable"
    OVERLOADED = "overloaded"
    UNCONFIGURED = "unconfigured"
}

map AccessByOrganization {
    key: String
    value: OrganizationAccess
}

structure OrganizationAccess {
    @required
    view: Boolean

    @required
    edit: Boolean

    @required
    manage: Boolean

    @required
    area: String
}
