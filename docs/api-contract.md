# API Contract Notes

## Query Validation

Maramataka endpoints validate query strings through explicit DTO classes:

- `DateLocationQueryDto` for date plus location/coordinates requests.

Validation keeps the current public behaviour:

- `date` must be `YYYY-MM-DD`.
- Requests must provide either `location` or all of `lat`, `lon`, and
  `timezone`.
- Latitude, longitude, and IANA timezone values are validated before reaching
  domain services.

## Response Mapping

Controller responses that need shaping are mapped through explicit response DTO
functions instead of inline object literals. This keeps nullable/unavailable
fields, such as `distanceKm`, stable even when provider data changes.

The app shell uses `GET /maramataka/page` for the fast part of the normal page
load. It composes the cycle and moon details into one payload so the
selected-day and month views can render quickly when the location or date
changes. Dawn sky markers load separately from `GET /maramataka/star-markers`,
and the heavier `GET /maramataka/year` timeline also loads separately.

Generated maramataka responses include an API-safe `ruleSet` summary. The
summary carries the source id/name/version, `mataVersion`, metadata schema
version, and stable rule-set fingerprint so clients can explain which rule
inputs produced a date without needing the full registered rule set.

## Maramataka Date Calculator

`POST /api/maramataka/date` accepts a local `date`, preset `location`
and optional `time` (HH:mm). The standalone page is at `/`.
Old `/date/` and `/birthday/` bookmarks redirect to `/` on the standalone
server. The full calendar API still serves the calculator at `/date/`. The original
`POST /api/maramataka/birthday` alias shares the same handler and quotas.
Legacy response field names are retained for compatibility.
The calculator accepts local dates from 1900-01-01 through 2099-12-31
inclusive. Dates outside that range return HTTP 400 on both routes.
The range limits only the input, not the next occurrence.
Inputs stay in the request body.
The response uses `no-store`.

`selectedAt` is the chosen instant (local midnight by default). Top-level
`startsAt`, `endsAt` and `selectedSky` describe its mata. `nextBirthday`
and `birthdaySky` describe the current or upcoming exact repeat after that
interval, or are null if none is found. `observedOnWhiro` is always false.
`skippedShortMarama` identifies skipped shorter cycles during the search.
Each sky gives Moon phase and illumination at its own opening moonrise.
`rise` is the marama marker's first upward crossing of the apparent
horizon within that interval at the selected location. Azimuth is in degrees
clockwise from north. A null rise means no crossing. A null sky means unavailable.
`rise.light` uses the apparent altitude of the Sun’s centre at the crossing:
`daylight` at or above 0°, `night` at or below −18°, and `twilight` in between.
This describes sky brightness, not guaranteed visibility.

## Error Shape

The API uses a global exception filter. Error responses use this shape:

```json
{
  "statusCode": 400,
  "error": "Bad Request",
  "message": "date must be in YYYY-MM-DD format",
  "path": "/maramataka/page?date=bad",
  "timestamp": "2026-01-01T00:00:00.000Z"
}
```

## OpenAPI

The API exposes generated OpenAPI JSON at `/api/openapi.json`. This is kept
JSON-only for now so the docs remain reviewable without relaxing the strict
security headers for an embedded Swagger UI page.

Controller annotations describe the stable endpoint purpose, query parameters,
cache behavior, common error responses, and the main response body shapes.
Those response schemas are maintained as reusable OpenAPI schema constants so
the generated docs can stay readable while the domain objects remain shared
TypeScript interfaces.
