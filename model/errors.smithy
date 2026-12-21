$version: "2"

namespace dev.captureledger

@error("client")
@httpError(400)
structure BadRequest {
    @required
    error: String

    message: String

    hint: String
}

@error("client")
@httpError(404)
structure NotFound {
    @required
    error: String

    message: String

    hint: String
}

@error("client")
@httpError(409)
structure Conflict {
    @required
    error: String

    message: String

    hint: String
}

@error("client")
@httpError(413)
structure TooLarge {
    @required
    error: String

    message: String

    hint: String
}

@error("client")
@httpError(422)
structure Unprocessable {
    @required
    error: String

    message: String

    hint: String
}

@error("client")
@httpError(429)
structure BudgetExceeded {
    @required
    error: String

    message: String

    hint: String
}

@error("server")
@httpError(500)
structure InternalFailure {
    @required
    error: String

    message: String

    hint: String
}

@error("server")
@httpError(502)
structure UpstreamFailure {
    @required
    error: String

    message: String

    hint: String
}

@error("server")
@httpError(503)
structure Unavailable {
    @required
    error: String

    message: String

    hint: String
}
