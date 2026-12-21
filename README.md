# Chess Engine

A Java 21 chess rules engine with a Spring Boot REST API and a browser interface for playing Stockfish, sharing one device or joining a private room. Java generates legal moves, applies accepted moves, tracks history and evaluates each position.

Repository: https://github.com/md2004sameer/Chess

## What is implemented

- Pseudo-legal move generators for all six piece types, followed by legal-move filtering and king-safety checks.
- Castling, en passant, pawn promotion, check, checkmate, and stalemate.
- Threefold-repetition and fifty-move draw claims, plus automatic fivefold-repetition and seventy-five-move draws.
- Insufficient-material detection for a defined subset of positions.
- Move history in coordinate form and generated Standard Algebraic Notation (SAN).
- Optional Spring Security accounts, instant guest play and private local and Stockfish boards.
- A REST API for independent games, legal moves, draw claims, resignation, and move history.
- Private online rooms with WebSocket updates, optional clocks, seat selection, QR invitations and private rejoin links.
- A static browser UI with legal-destination hints, promotion choices, board flipping, game status, and move history.
- Unit and API tests, including perft counts for established reference positions.
- Dockerfile and Docker Compose configuration.

Stockfish 19 Lite runs in a browser worker only during computer play. It chooses moves and suggests hints. The Java engine validates the moves for both colors.

## Technology stack

| Area | Technology |
|---|---|
| Language | Java 21 |
| Backend | Spring Boot 4.1.3, Spring MVC, Spring Security, Spring WebSocket |
| Build | Gradle Wrapper 9.8.1 |
| Dependency management | Spring Dependency Management 1.1.7 |
| Tests | JUnit Jupiter, Spring MVC test support, JUnit Platform |
| Frontend | HTML, CSS, vanilla JavaScript |
| Container | Docker, Docker Compose |

The frontend has no separate package manager or build step. The Spring Boot application serves the files in `src/main/resources/static`.

## Architecture and design diagrams

The diagrams are split by purpose so each can be opened and previewed independently.

- [System architecture](docs/architecture.md) — browser, Spring Boot API, game-session registry, and chess engine layers.
- [Application class diagram](docs/class-diagram.md) — API controllers, service/session management, DTOs, domain objects, and API errors.
- [Chess engine class diagram](docs/chess-engine-class-diagram.md) — `Game`, `GameState`, move validation/execution, status evaluation, move generators, board, and rule-model relationships.

Each diagram is a separate Mermaid Markdown file. GitHub renders the diagrams when opened; in VS Code, open a file and use `Cmd+Shift+V` on macOS or `Ctrl+Shift+V` on Windows/Linux.

## Chess rules and state

The board is stored as an 8x8 array. Row 0 represents rank 8, row 7 represents rank 1, and column 0 represents file `a`. API square names use algebraic coordinates such as `e2` and `e4`.

| Rule or capability | Implementation status |
|---|---|
| Pawn, knight, bishop, rook, queen, and king movement | Implemented as pseudo-legal generation, then filtered for legal moves. |
| Captures and protection against capturing the opposing king | Implemented. |
| Check detection and king safety | Implemented; candidate moves are simulated on a copy before acceptance. |
| Kingside and queenside castling | Implemented with rights, rook presence, path clearance, and attacked-square checks. |
| En passant | Implemented, including its effect on the resulting position and king-safety validation. |
| Promotion | Implemented to queen, rook, bishop, or knight. The API requires a promotion choice for a pawn reaching the last rank. |
| Checkmate and stalemate | Implemented. |
| Fifty-move and threefold-repetition claims | Implemented as claims, not automatic draws. |
| Seventy-five-move and fivefold-repetition draws | Implemented as automatic draw conditions. |
| Insufficient material | Partially covered by a conservative detector: bare kings, one minor piece, and bishop-only positions where all bishops are on the same square color. Other material combinations are not fully adjudicated. |
| SAN move history | Implemented for ordinary moves, captures, disambiguation, castling, promotion, check, and checkmate. |
| Tournament certification or complete FIDE-rule verification | Not established by this repository. Passing tests is evidence for the tested positions, not a certification of complete rule compliance. |
| Clocks and PGN export | Server-managed clocks in private rooms and computer games. All modes support PGN export. |
| Computer play | Five strength settings. Hints and takebacks in untimed games. |
| FEN import or export, PGN import | Not implemented. |

Each `Game` owns its state and history. Its constructor copies the supplied state; `getState()` and `board()` return copies for inspection. Callers should submit moves through `Game.playMove()` rather than changing a returned snapshot.

Position repetition keys include the board placement, side to move, castling rights, and an en-passant target only when a legal en-passant capture is available. Three occurrences make a draw claim available; five occurrences trigger the implemented automatic draw rule. The fifty-move claim threshold is 100 half-moves without a pawn move or capture, while the automatic seventy-five-move threshold is 150 half-moves.

## Guest play and accounts

All three game modes work as a guest. Choose **Sign in** to register with a unique email and username. Usernames accept 3–24 letters (ASCII), digits or underscores. Both identifiers are case-insensitive. New passwords must have at least 6 characters and fit in 72 UTF-8 bytes. The app stores BCrypt hashes with cost 11.

Open the verification link and confirm before signing in with your username or email. **For local development**, check the newest file in `./data/rooms/outbox` for the link. Verification and email changes expire after 24 hours. Password reset links expire after 30 minutes. Each link works once.

Use **Players** to search public profiles and follow other players. **My profile** lets you edit your details, upload a photo, make your profile private or manage your account. Private profiles and avatars are visible only to their owners. New registrations become public after verification. Existing accounts start private and can add an email for recovery.

Local and computer games are saved after creation and each accepted action. Guests can reopen a board after a server restart with the same browser's HttpOnly `CHESSGUEST` cookie and game ID. Guest saves expire 24 hours after the last play. Signing in preserves access to that browser's guest boards. Signing out clears the guest cookie.

Boards started while signed in belong to that account. The home page offers the most recently played unfinished board for each mode. Select your username and **Game history** to browse completed games, review a position, download or import PGN, or open **In progress** to resume a particular board on another device. Online seats claimed while signed in are linked to the account. A private seat link also grants control of that seat, so keep it private. Display names are editable.

## REST API

The API is served by the same application as the frontend. All routes are relative to the application's origin.

| Method | Route | Request | Successful response |
|---|---|---|---|
| `POST` | `/api/games` | No body required | `201 Created`; a new game snapshot and a `Location` header pointing to `/api/games/{gameId}`. |
| `GET` | `/api/games/{gameId}` | UUID path parameter | `200 OK`; current game snapshot. |
| `GET` | `/api/games/{gameId}/snapshot` | UUID path parameter | One consistent response containing the game, move history and legal moves. |
| `GET` | `/api/games/{gameId}/legal-moves` | UUID path parameter | `200 OK`; array of all legal moves for the active side, or an empty array when the game is over. |
| `POST` | `/api/games/{gameId}/moves` | Move request JSON | `200 OK`; updated game snapshot. |
| `GET` | `/api/games/{gameId}/moves` | UUID path parameter | `200 OK`; accepted moves in coordinate form. |
| `POST` | `/api/games/{gameId}/draw` | No body required | `200 OK` if a fifty-move or threefold-repetition draw is claimable. |
| `POST` | `/api/games/{gameId}/resign` | No body required | `200 OK`; game status becomes `RESIGNED`. |

### Move request

The `from` and `to` fields must be valid algebraic squares. `promotion` is optional for ordinary moves and accepts one of `q`, `r`, `b`, or `n`; letter case is ignored.

```json
{
  "from": "e2",
  "to": "e4"
}
```

To promote a pawn, send the promotion choice:

```json
{
  "from": "e7",
  "to": "e8",
  "promotion": "q"
}
```

The promotion example is valid JSON; it is a legal chess move only when the referenced game is at a position where the pawn can move from `e7` to `e8`.

### Game snapshot

A game response contains these fields:

- `gameId`: UUID string.
- `status`: one of `ACTIVE`, `CHECK`, `CHECKMATE`, `RESIGNED`, `STALEMATE`, `DRAW_FIFTY_MOVE`, `DRAW_THREEFOLD_REPETITION`, `DRAW_INSUFFICIENT_MATERIAL`, `DRAW_SEVENTY_FIVE_MOVE`, or `DRAW_FIVEFOLD_REPETITION`.
- `activeColor`: `WHITE` or `BLACK`.
- `board`: 8 rows of 8 cells, with rank 8 first and file `a` first in each row. Empty squares are `null`; occupied squares use `color`, `type`, and `symbol`.
- `moveCount`: number of accepted plies, so one move by White increments it to 1.
- `canClaimDraw`: whether the current position meets the fifty-move or threefold-repetition claim threshold.
- `sanHistory`: SAN notation for accepted moves in order.

For example, the start of a game has the following board and state. The example uses the actual 8x8 response shape.

```json
{
  "gameId": "7ad9d826-5b52-49d4-a25c-b3ff3b5f58b0",
  "status": "ACTIVE",
  "activeColor": "WHITE",
  "board": [
    [
      {"color":"BLACK","type":"ROOK","symbol":"r"},
      {"color":"BLACK","type":"KNIGHT","symbol":"n"},
      {"color":"BLACK","type":"BISHOP","symbol":"b"},
      {"color":"BLACK","type":"QUEEN","symbol":"q"},
      {"color":"BLACK","type":"KING","symbol":"k"},
      {"color":"BLACK","type":"BISHOP","symbol":"b"},
      {"color":"BLACK","type":"KNIGHT","symbol":"n"},
      {"color":"BLACK","type":"ROOK","symbol":"r"}
    ],
    [
      {"color":"BLACK","type":"PAWN","symbol":"p"},
      {"color":"BLACK","type":"PAWN","symbol":"p"},
      {"color":"BLACK","type":"PAWN","symbol":"p"},
      {"color":"BLACK","type":"PAWN","symbol":"p"},
      {"color":"BLACK","type":"PAWN","symbol":"p"},
      {"color":"BLACK","type":"PAWN","symbol":"p"},
      {"color":"BLACK","type":"PAWN","symbol":"p"},
      {"color":"BLACK","type":"PAWN","symbol":"p"}
    ],
    [null, null, null, null, null, null, null, null],
    [null, null, null, null, null, null, null, null],
    [null, null, null, null, null, null, null, null],
    [null, null, null, null, null, null, null, null],
    [
      {"color":"WHITE","type":"PAWN","symbol":"P"},
      {"color":"WHITE","type":"PAWN","symbol":"P"},
      {"color":"WHITE","type":"PAWN","symbol":"P"},
      {"color":"WHITE","type":"PAWN","symbol":"P"},
      {"color":"WHITE","type":"PAWN","symbol":"P"},
      {"color":"WHITE","type":"PAWN","symbol":"P"},
      {"color":"WHITE","type":"PAWN","symbol":"P"},
      {"color":"WHITE","type":"PAWN","symbol":"P"}
    ],
    [
      {"color":"WHITE","type":"ROOK","symbol":"R"},
      {"color":"WHITE","type":"KNIGHT","symbol":"N"},
      {"color":"WHITE","type":"BISHOP","symbol":"B"},
      {"color":"WHITE","type":"QUEEN","symbol":"Q"},
      {"color":"WHITE","type":"KING","symbol":"K"},
      {"color":"WHITE","type":"BISHOP","symbol":"B"},
      {"color":"WHITE","type":"KNIGHT","symbol":"N"},
      {"color":"WHITE","type":"ROOK","symbol":"R"}
    ]
  ],
  "moveCount": 0,
  "canClaimDraw": false,
  "sanHistory": []
}
```

The legal-moves and move-history endpoints return `MoveDto` objects with `from`, `to`, and `promotion`. An ordinary move has a `null` promotion field:

```json
[
  {"from": "e2", "to": "e4", "promotion": null}
]
```

This is an example of the response item shape, not the full opening legal-move list.

### Calling the API

Guest and browser clients keep the HttpOnly session cookie. Read the CSRF token from `GET /api/auth/session` and send it in `X-CSRF-TOKEN` on POST, PUT, PATCH and DELETE requests. Fetch a new token after login, logout or expiry. API clients can use bearer tokens as described below.

| Method | Route | Behavior |
|---|---|---|
| GET | `/api/auth/session` | Returns the current username or null, a CSRF token and the Google sign-in flag. |
| POST | `/api/auth/register` | Accepts JSON with `username`, `email` and `password`. Returns 201 on creation. |
| POST | `/api/auth/login` | Accepts URL-encoded form fields `username` (or email in this field) and `password`. Returns 204 on success. |
| POST | `/api/auth/logout` | Ends the session and returns 204. |
| GET | `/api/games/recent`, `/api/computer/recent` | Returns a signed-in player's latest board summary or an empty body. |

#### Token authentication

Send JSON to `/api/v1/auth` using POST. Public authentication requests need no cookie. Send `Authorization: Bearer <accessToken>` for authenticated API calls including logout. Bearer requests do not need a CSRF token.

| Path | Fields | Result |
|---|---|---|
| `/signup` | `username`, `email`, `password` | 201 and a verification message. A duplicate identifier returns 409. |
| `/verify-email` | `token` | 204 after confirming registration or an email change. |
| `/resend-verification`, `/forgot-password` | `email` | 202. Eligible accounts receive a new link. |
| `/reset-password` | `token`, `newPassword` | 204 and all logins revoked. |
| `/login` | `identifier` (username or email), `password` | Returns `accessToken`, `refreshToken`, `tokenType`, `expiresIn` (seconds) and `refreshExpiresAt` (epoch milliseconds). |
| `/refresh` | `refreshToken` | Returns a replacement pair. Discard both old tokens. |
| `/logout` | No body | 204 and both tokens revoked for that login. |

Access lasts up to 15 minutes. Refresh tokens expire 30 days after login. Refresh once at a time because reusing a spent refresh token revokes that login, including its latest pair.

#### Player profiles

All paths below start with `/api/v1/users`. Public reads omit email. Profile responses include `username`, `avatarUrl` when present, `createdAt`, `updatedAt`, `followersCount`, `followingCount`, `following` and the editable fields below.

| Method | Path | Behavior |
|---|---|---|
| GET | `?q=alex&page=0&size=20` | Search public usernames. Returns `items`, `page`, `size` and `total`. Pages start at zero and size ranges from 1 to 50. |
| GET | `/{username}`, `/{username}/avatar` | Read a visible profile or its PNG. |
| GET | `/me` | Read your own profile, including email and verification status. |
| PUT | `/me` | Replace `displayName` (60 characters), `bio` (500), `location` (80), `links` (up to five HTTPS URLs, 500 each) and `privateProfile` (boolean). |
| PATCH | `/me/avatar` | Send multipart field `avatar`. JPEG and PNG uploads up to 2 MB and 4096 pixels per side are cropped to 256 × 256. |
| POST, DELETE | `/{username}/follow` | Follow or unfollow a player. |
| PATCH | `/me/password`, `/me/email` | Send `currentPassword` with `newPassword` or `newEmail`. Address changes take effect after verification. Both changes end all logins when complete. |
| DELETE | `/me` | Send `currentPassword` to delete the account, revoke logins and remove follows and the avatar. |

#### Saved games and statistics

All game history routes require a login and only read the caller's archive. Public statistics follow the profile's visibility settings. Head-to-head records are from the signed-in caller's perspective.

| Method | Path | Behavior |
|---|---|---|
| GET | `/api/v1/games/history` | Completed games and PGN imports, newest first. Filter by `mode`, `opponent`, `result`, `from` and `to`. |
| GET | `/api/v1/games/active` | Unfinished games with IDs for resumption. Supports `mode`. |
| GET | `/api/v1/games/{id}/replay?ply=0` | Returns the game summary, SAN, coordinate moves and board at a half-move index. Zero is the starting position. Omitting `ply` returns the last position. |
| GET | `/api/v1/games/{id}/pgn` | Download the main line as PGN. |
| POST | `/api/v1/games/import` | Send raw UTF-8 PGN with `Content-Type: application/x-chess-pgn` or `text/plain`. Returns the new archive item. |
| GET | `/api/v1/users/{username}/stats` | Completed and scored game counts, wins, losses, draws, win percentage, current and longest win streaks, playing time and five most played recognized openings. |
| GET | `/api/v1/users/{username}/head-to-head` | Same statistics restricted to online games played against the specified account. |

Both lists return `items`, `page`, `size` and `total`. Pages start at zero. The default size is 20 with a maximum of 50. Dates use inclusive UTC calendar days in `YYYY-MM-DD` format. Opponent names match exactly without regard to case. Modes are `LOCAL`, `COMPUTER`, `ONLINE` and `IMPORT`. Results are `WIN`, `LOSS`, `DRAW`, `WHITE_WIN`, `BLACK_WIN` and `IMPORTED`. For example, `/api/v1/games/history?mode=ONLINE&result=WIN&from=2026-01-01&page=0&size=10` returns the first ten matching wins.

Win rate and streaks use completed computer and online games. Local shared boards count toward game totals, time and openings. Imported records are private study material and excluded from statistics. Timed games use consumed clock time. Untimed duration is the elapsed interval from the first move to the final action and can include breaks. Opening recognition uses the longest matching move sequence from the built-in list. Unrecognized lines display as Other.

PGN import accepts one standard starting position, up to 64 KiB and 600 half-moves. It checks main-line moves against the chess engine and skips comments, annotations and variations. Custom FEN starts are unsupported. Export regenerates the game tags and main line.

#### Guest game example

Send the current `moveCount` in `X-Game-Revision` when posting a local move, draw claim or resignation. An omitted header means the initial position (zero). On HTTP 409 with `STALE_POSITION`, fetch the latest snapshot and let the player choose their next action.

This example starts a guest game and plays a move using curl and Python 3.

```bash
base=http://localhost:8080/api
cookies=$(mktemp)
token=$(curl -fsS -c "$cookies" "$base/auth/session" | python3 -c 'import json,sys; print(json.load(sys.stdin)["csrfToken"])')
game=$(curl -fsS -b "$cookies" -c "$cookies" -H "X-CSRF-TOKEN: $token" -X POST "$base/games" | python3 -c 'import json,sys; print(json.load(sys.stdin)["gameId"])')
curl -fsS -b "$cookies" -H "X-CSRF-TOKEN: $token" -H "X-Game-Revision: 0" -H "Content-Type: application/json" \
  -d '{"from":"e2","to":"e4"}' "$base/games/$game/moves"
curl -fsS -b "$cookies" "$base/games/$game/legal-moves"
curl -fsS -b "$cookies" "$base/games/$game/moves"
rm -f "$cookies"
```

### Errors and CORS

Expected API errors use this JSON shape:

```json
{
  "code": "ILLEGAL_MOVE",
  "message": "The move does not match the piece's movement rules."
}
```

| HTTP status | Error code | Meaning |
|---|---|---|
| `400 Bad Request` | `INVALID_REQUEST` | Malformed JSON, invalid square or promotion value, missing move body, or malformed UUID path parameter. |
| `401 Unauthorized` | `INVALID_LOGIN`, `SIGN_IN_REQUIRED` | Credentials failed or an account is required. |
| `403 Forbidden` | `CSRF_INVALID` | Refresh the session token before retrying. |
| `404 Not Found` | `GAME_NOT_FOUND` | The board is missing, expired or belongs to another player. |
| `422 Unprocessable Content` | `ILLEGAL_MOVE` | A well-formed move violates chess rules, or a draw is claimed when neither supported claim rule is available. |
| `409 Conflict` | `GAME_FINISHED` | A move, draw claim, or resignation conflicts with a game that has already ended. |

CORS is disabled unless allowed origins are configured. Set `CHESS_CORS_ALLOWED_ORIGINS` to an exact trusted origin or a comma-separated list. These origins receive credentialed access, including `X-CSRF-TOKEN` and the exposed `Location` header. Use `credentials: "include"` from a separate same-site frontend. The session cookie uses SameSite=Lax.

For example, to allow a frontend served from port 3000:

```bash
CHESS_CORS_ALLOWED_ORIGINS=http://localhost:3000 ./gradlew bootRun
```

The included frontend uses the relative API paths `api/games` and `api/computer` and is served by the same application, so it does not need a separate backend URL or CORS configuration.

## Browser frontend

Open `http://localhost:8080/` after starting the Spring Boot application.

- **Play vs computer** lets you choose a difficulty, play White, Black or Random and set a time limit. Stockfish opens when you play Black.
- **Play a friend** lets you pick White (default), Black or Random, enter an optional name and choose a time limit. Send a public invite link or room code, show the QR code, or use the device share sheet where available. Both players need to be able to reach the same server address.
- **Join a game** opens the invite dialog. Enter a short code, room ID or link. The Paste button uses the browser's clipboard permission.
- **Share one device** opens a local board for two players. With a game in progress, **Resume** continues it and **New local game** starts fresh after confirmation. The home page shows the last known position for each unfinished game, with the most recently played or created board first. Signing in also restores previews of local and computer games across devices. Save your own **Private rejoin link** to recover an online seat in another tab or browser. Share only the public invite with your opponent.

Online games are untimed by default and pause moves when a player disconnects. For a timed room, choose 3, 5, 10 or 15 minutes per player with no increment. The server starts White's clock when both players connect. Time continues during disconnections and reloads. A flag fall normally loses the game. When the opponent has insufficient mating material, including a lone king, the result is `DRAW_TIMEOUT`. The material check also applies to computer games. A rematch resets both clocks to the original limit.

QR codes are generated in the browser using the bundled [uqr](src/main/resources/static/vendor/uqr-LICENSE.txt) library. Only the public invitation URL goes into the code.

The player with more material has a small lead indicator next to their captures. It counts pawns as 1, bishops and knights as 3, rooks as 5 and queens as 9. It follows the position on display, including promotions and game review.

The board includes legal destinations, captured pieces, an active-player indicator, check highlights, promotion choices, board flipping, draw claims, resignation, and SAN move history in all modes.

Drag pieces with a mouse or touch, tap two squares, or use the arrow keys and Enter. Escape cancels a drag, selection or premove. The board respects reduced motion preferences. A stronger highlight marks the last move's destination. A red outline identifies each piece giving check.

Open **Moves** to review a position. On wide screens the move list can stay beside the board as you play. In review, use the left and right arrow keys to step through positions, Home and End to jump to either end, and Escape to return. Live games continue during review. After a game, **Replay** advances automatically and **Pause** stops playback. Results show the number of individual moves by both players, total captures and duration. Timed duration counts time spent on both clocks. Untimed duration includes breaks between the first move and game end. Older saved rooms without timestamps show a dash for unknown duration. You can export PGN from the result or **More**.

Under **More**, choose a desktop board size, edit player names or toggle sound. Timed games also offer optional clock alerts at 30, 10 and 5 seconds on your own clock. Muting sound silences these alerts. Online connection indicators show approximate browser-reported latency to the server. A timed disconnect shows the running game clock. Untimed rooms have no disconnect countdown. A translucent piece shows a queued premove until it executes or is cancelled.

**More → Appearance** previews both sides before you apply a combination. All pieces use the Signature design. Choose Standard, Ivory & Walnut, Frost & Navy, Rose & Plum or Bold. Each finish works with Forest Green, Walnut Wood, Ocean Blue, Midnight, Sandstone or High contrast boards. Use **Move highlights** to set the last move and legal destination colors independently. Choose Slow, Normal, Fast or Off and tap **Test move** to preview the animation. Reduced motion takes priority. Reset and apply to return to Standard Signature pieces on Forest Green with normal speed. These settings stay in your browser and also update the home preview.

Online rooms use `/ws/chess` on the same host as the page. The server validates the seat, turn, and position before applying a move, saves the result to PostgreSQL or the configured directory, then sends the updated board, legal moves, and history to both players. Both players must agree to an online rematch. It swaps colors and creates new private seat links.

### Playing Stockfish

Stockfish searches during a short pause that follows your pace. Checks, captures, promotions and positions with many options can lengthen that pause. You can select your next piece while the reply lands. Forced replies come sooner, and the extra pause disappears when Stockfish has 20 seconds or less. Hints appear as soon as the search finishes.

In untimed games, **Hint** highlights a piece. **Reveal** then shows its destination and a move arrow. **Take back** reverses the moves since your last turn and restores any captured pieces, including while the engine is thinking. Timed games allow 3, 5, 10 or 15 minutes per player without increment. The clock starts after White moves and runs even if you leave. The engine can only think while the board is open. If the worker fails during its timed turn, the app requests a pause from the server. After a confirmed pause, use Retry. The clock resumes when the server accepts the engine reply. A rematch swaps colors and keeps your settings. Use **More → New game & difficulty** to change them.

| Difficulty | Stockfish skill | Maximum depth | Search time target |
|---|---:|---:|---:|
| Beginner | 0 | 1 | 100 ms |
| Easy | 3 | 4 | 200 ms |
| Intermediate | 8 | 8 | 450 ms |
| Advanced | 15 | 15 | 900 ms |
| Expert | 20 | 22 | 1800 ms |

The worker receives the full move history in UCI notation. Hints use Expert settings. Strength varies with device speed. The engine files are served from [vendor/stockfish](src/main/resources/static/vendor/stockfish) and need no external service or native installation. The unmodified single-threaded Lite JavaScript and WebAssembly files come from [stockfish@19.0.2](https://www.npmjs.com/package/stockfish/v/19.0.2). See the [GPLv3 license](src/main/resources/static/vendor/stockfish/Copying.txt) and [corresponding source and build instructions](https://github.com/nmrugg/stockfish.js/tree/v19.0.2).

Computer games require a server connection. The tab stores a separate game ID for resuming. Signed-in saves survive restarts. Guest saves last for 24 hours after the last play. The server checks move legality, clocks and game revisions. This is single-player practice, so both sides submit moves from the same browser.

- `POST /api/computer` creates a game with settings such as `{"color":"WHITE","level":2,"minutes":0}`.
- `GET /api/computer/{id}` returns the board, legal moves, history, settings, clock and revision.
- `POST /api/computer/{id}` accepts `{"type":"move","revision":0,"move":{"from":"e2","to":"e4"}}` or a revision with `draw`, `resign`, `undo` or `pause-engine`. Only a running computer turn can be paused. A stale revision returns the latest snapshot without applying the action.
- `GET /api/computer/{id}/positions/{ply}` returns a review position.

## Run locally

### Prerequisites

- JDK 21.
- Git.
- Docker Engine and the Docker Compose plugin only if using the container setup.

Gradle is not required as a separate installation; use the included wrapper.

### Clone and start

```bash
git clone https://github.com/md2004sameer/Chess.git
cd Chess
./gradlew clean test
./gradlew bootRun
```

The application listens on port 8080 by default.

- Browser UI: http://localhost:8080/
- API root: http://localhost:8080/api/games

There is no Swagger/OpenAPI UI configured. Use the endpoint table and curl examples above to explore the API.

### Build a JAR

```bash
./gradlew bootJar
```

The executable Spring Boot JAR is written under `build/libs/`.

### Run with Docker Compose

```bash
docker compose up --build -d
```

Open http://localhost:8080/. The Compose file maps the container's port 8080 to host port 8080 by default.

To use another host port:

```bash
CHESS_PORT=8081 docker compose up --build -d
```

To configure CORS for an independently hosted frontend:

```bash
CHESS_CORS_ALLOWED_ORIGINS=https://frontend.example.com docker compose up --build -d
```

View logs and stop the container:

```bash
docker compose logs -f chess
docker compose down
```

The Dockerfile uses a Java 21 JDK image to build the JAR and a Java 21 JRE image to run it as a non-root user.

### Serve from an existing HTTPS host

Run one instance of the JAR or Docker image behind the host's TLS proxy. Forward HTTP and WebSocket upgrades to the same port, preserve the public host, and send the usual `X-Forwarded-Proto`, `X-Forwarded-For`, and `X-Forwarded-Port` headers. If deploying under a path such as `/chess`, set `SERVER_SERVLET_CONTEXT_PATH=/chess` and forward that path intact.

For PostgreSQL, back up the database before upgrading. Set `CHESS_JDBC_URL` to a PostgreSQL JDBC connection that supports migrations, such as `jdbc:postgresql://HOST/neondb?sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory`. Supply `CHESS_JDBC_USER` and `CHESS_JDBC_PASSWORD` through server secrets. The configured role must be able to create and alter the app schema's tables and indexes and read and write application data.

Flyway runs [the migrations](db/migrations) at startup. On an existing manually initialized PostgreSQL schema it starts at baseline 0 and replays the idempotent first three scripts before creating the game archive and temporary guest boards. Use a dedicated database or schema. Leave applied migrations unchanged and add the next numbered SQL script in both `db/migrations` and `src/main/resources/db`. Gradle checks that the copies agree. Local H2 initializes the legacy account tables and uses Flyway from version 004 onward.

Configure Hikari with `CHESS_POOL_MAX` (4), `CHESS_POOL_MIN` (0), `CHESS_POOL_IDLE` (60000 ms) and `CHESS_POOL_TIMEOUT` (8000 ms). Migrations use separate startup connections.

Without PostgreSQL the app uses `./data/rooms` and a file-backed H2 database in `accounts`. Startup imports legacy `player-*.hash` files once and leaves the originals in place. Existing PBKDF2 hashes upgrade on successful login when the password fits the BCrypt byte limit. Restrict access to this data directory and keep it outside the web root. Set `CHESS_ROOM_DATA_DIR` to a writable directory on persistent storage. For Docker, mount the directory or volume where the container user `10001` can write. Open the public HTTPS page before creating an invite so its link uses the public address and the client connects over secure WebSockets.

Render's Free web service clears local files on restart, redeploy, or idle spin-down. Use PostgreSQL for rejoin across deployments. File snapshots are not automatically imported. Uncached online room snapshots expire after 30 days without updates, except unfinished account-linked games. Completed account history remains available for replay after room cleanup. Disconnected rooms leave memory after 30 minutes.

Use `GET /health` for HTTP liveness. It returns `{"status":"UP"}` without waking the database. Use `GET /health/ready` for readiness. It checks SQL and configured Redis, returns 503 if either check fails, and reports `DISABLED` when Redis is omitted. Each address can make up to 600 API requests and WebSocket messages per minute, including up to 30 game creations or rematch requests. Login, registration, email verification, recovery and credential changes including account deletion share a limit of 15 attempts per minute per address. REST returns HTTP 429 with Retry-After when limited.

### Account services

Configure secrets on the server. Keep the data directory private even when using PostgreSQL.

- **Email** — Set `CHESS_PUBLIC_URL` to the public HTTPS base URL, `CHESS_MAIL_FROM` to a sender address and `SPRING_MAIL_HOST`, `SPRING_MAIL_PORT` (typically 587), `SPRING_MAIL_USERNAME` and `SPRING_MAIL_PASSWORD` for authenticated SMTP with STARTTLS. SMTP messages run after commit on a bounded background queue with retries after 1, 4 and 16 seconds. The queue is in memory. If delivery fails or the server restarts before sending, request a fresh link. Without an SMTP host, only localhost and 127.0.0.1 base URLs support delivery, via files in `CHESS_ROOM_DATA_DIR/outbox`. These files contain live links. The default base URL is `http://localhost:8080`.
- **Redis** — Set `CHESS_REDIS_URL` for logout blacklisting. Docker Compose provides Redis automatically. A standalone server without Redis uses SQL revocation only.
- **Avatars** — Set `CHESS_S3_BUCKET` and `CHESS_S3_REGION` (default `us-east-1`). Give the AWS SDK credentials via an instance role or environment variables with GetObject, PutObject and DeleteObject permissions on `avatars/*`. Keep the bucket private. For a path-style compatible service set `CHESS_S3_ENDPOINT`. Without a bucket, avatars use `CHESS_ROOM_DATA_DIR/avatars`.
- **Google sign-in** — Set `SPRING_SECURITY_OAUTH2_CLIENT_REGISTRATION_GOOGLE_CLIENTID` and `SPRING_SECURITY_OAUTH2_CLIENT_REGISTRATION_GOOGLE_CLIENTSECRET`. Register the public base URL followed by `/login/oauth2/code/google` as the redirect URI. Google sign-in requires a verified email and creates a separate identity. An existing password account with that email must use its original sign-in method. New Google users can use password reset to set a password for account management.

## Tests

Run the Java tests with `./gradlew test`. Set `CHESS_TEST_JDBC_URL`, `CHESS_TEST_USER` and `CHESS_TEST_PASSWORD` to run integration tests against a disposable database. Flyway creates the schema. To run the browser checks against a fresh JAR, run `./gradlew bootJar`, `npm ci`, `npx playwright install` and `npm test`. CI runs both suites with temporary PostgreSQL and Redis services.

Run the Java suite:

```bash
./gradlew test
```

Or run the full verification task:

```bash
./gradlew check
```

To run a focused test class:

```bash
./gradlew test --tests 'com.sameer.chess.movegen.PerftTests'
./gradlew test --tests 'com.sameer.chess.api.GameControllerTests'
```

The test suite covers:

- **Move generation:** separate tests for pawns, knights, bishops, rooks, queens, kings, and the move-generator factory.
- **Move legality:** attack detection, invalid moves, active-side ownership, king safety, and legal-move API behavior.
- **Special and terminal rules:** castling, en passant, promotion, checkmate, stalemate, draw claims, automatic draw conditions, resignation, and game lifecycle.
- **State and history:** defensive snapshots, independent game state, position repetition, move history, and SAN notation.
- **HTTP contract:** controller and service behavior, DTO shape, malformed requests, error status codes, draw and resignation routes, and CORS configuration.
- **Perft:** counts for the initial position, Kiwipete, an endgame position, a promotion/check-evasion position, and a tactical position.

The perft tests compare generated legal-move-tree counts with reference values. For example, the initial position is tested at 20, 400, and 8,902 nodes at depths 1, 2, and 3; Kiwipete is tested at 48, 2,039, and 97,862 nodes. These tests are useful checks of move generation, but they do not by themselves establish complete chess-rule correctness.

## Project layout

```text
.
├── build.gradle
├── settings.gradle
├── gradlew
├── gradle/wrapper/
├── Dockerfile
├── compose.yaml
└── src
    ├── main
    │   ├── java/com/sameer/chess
    │   │   ├── api/       # REST controller, service, DTOs, error mapping, CORS
    │   │   ├── board/     # 8x8 board representation
    │   │   ├── engine/    # validation, attacks, execution, status evaluation
    │   │   ├── game/      # game lifecycle, state, history, draw rules
    │   │   ├── model/     # domain values and enums
    │   │   └── movegen/   # per-piece pseudo-legal move generators
    │   └── resources
    │       ├── application.properties
    │       └── static/
    │           ├── index.html
    │           ├── styles.css
    │           └── app.js
    └── test/java/com/sameer/chess/
        ├── api/
        ├── engine/
        ├── game/
        ├── model/
        ├── movegen/
        └── util/
```

## Limitations and possible next steps

- The server caches active games in memory and saves games to PostgreSQL or local storage. Run one instance for WebSocket rooms and in-process coordination.
- Online play uses private two-seat invites. Accounts are optional and matchmaking is not available.
- Insufficient-material detection does not cover every theoretical dead position.
- Possible future additions include FEN support and PGN import.
- There is no top-level project license. The bundled libraries have their own licenses. Check licensing before redistributing or reusing the code.
