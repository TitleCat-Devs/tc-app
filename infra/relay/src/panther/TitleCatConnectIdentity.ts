import * as Effect from "effect/Effect";
import * as Jwk from "effect/jose/Jwk";
import * as Jwt from "effect/jose/Jwt";
import * as Schema from "effect/Schema";
import { normalizeRelayIssuer } from "@t3tools/shared/relayJwt";

const ISSUER = "https://app.titlecat.com/titlecat-admin";
const MAX_GRANT_LIFETIME_SECONDS = 300;

export const PublicJwkConfig = Schema.fromJsonString(
  Jwk.PublicJwk.check(
    Schema.makeFilter(
      (key) =>
        key.kty === "EC" &&
        key.crv === "P-256" &&
        key.x.length === 43 &&
        key.y.length === 43 &&
        (key.alg === undefined || key.alg === "ES256"),
      { expected: "an ES256 public key" },
    ),
  ),
);

const GrantClaims = Schema.Struct({
  sub: Schema.String.check(Schema.isPattern(/^titlecat:[1-9][0-9]*$/)),
  aud: Schema.String,
  purpose: Schema.Literal("panther-connect"),
  iat: Schema.Int,
  exp: Schema.Int,
  cnf: Schema.optionalKey(
    Schema.Struct({
      jkt: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)),
    }),
  ),
});

export class TitleCatConnectGrantRejected extends Schema.TaggedError<TitleCatConnectGrantRejected>()(
  "TitleCatConnectGrantRejected",
  {
    reason: Schema.Literals(["disabled", "invalid_grant", "proof_required"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export const isTitleCatSubject = (subject: string) => subject.startsWith("titlecat:");

export const hasTitleCatIssuer = (token: string) =>
  Jwt.decodeUnverified(token).pipe(
    Effect.map((jwt) => jwt.claims.iss === ISSUER),
    Effect.orElseSucceed(() => false),
  );

export const verifyGrant = Effect.fn("relay.titlecat.verify_grant")(function* (
  publicJwk: Jwk.PublicJwk | undefined,
  relayIssuer: string,
  token: string,
) {
  if (!publicJwk) return yield* new TitleCatConnectGrantRejected({ reason: "disabled" });

  const key = yield* Jwk.importPublic(publicJwk, "ES256").pipe(
    Effect.mapError(
      (cause) => new TitleCatConnectGrantRejected({ reason: "invalid_grant", cause }),
    ),
  );
  const { claims, protectedHeader } = yield* Jwt.verify(GrantClaims, token, key, {
    typ: "JWT",
    issuer: ISSUER,
    audience: normalizeRelayIssuer(relayIssuer),
    maxTokenAge: "5 minutes",
  }).pipe(
    Effect.mapError(
      (cause) => new TitleCatConnectGrantRejected({ reason: "invalid_grant", cause }),
    ),
  );
  if (
    protectedHeader.typ !== "JWT" ||
    claims.exp <= claims.iat ||
    claims.exp - claims.iat > MAX_GRANT_LIFETIME_SECONDS
  ) {
    return yield* new TitleCatConnectGrantRejected({ reason: "invalid_grant" });
  }
  return { sub: claims.sub, proofKeyThumbprint: claims.cnf?.jkt };
});
