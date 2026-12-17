// The worker and its matching WASM file come from stockfish@19.0.2 (GPLv3).
export const levels = [
  { name: "Beginner", skill: 0, depth: 1, ms: 100 },
  { name: "Easy", skill: 3, depth: 4, ms: 200 },
  { name: "Intermediate", skill: 8, depth: 8, ms: 450 },
  { name: "Advanced", skill: 15, depth: 15, ms: 900 },
  { name: "Expert", skill: 20, depth: 22, ms: 1800 }
];

function uci(move) {
  return move.from + move.to + (move.promotion || "");
}

export class Stockfish {
  #worker;
  #pending;

  stop() {
    this.#worker?.terminate();
    this.#worker = null;
    this.#pending?.(null);
  }

  search(moves, legal, level, minimumTime = 0) {
    if (this.#pending) this.stop();
    const playAt = performance.now() + minimumTime;
    const fresh = !this.#worker;
    const worker = this.#worker ||= new Worker(new URL("./vendor/stockfish/stockfish-19-lite-single.js", import.meta.url));
    const { skill, depth, ms } = levels[level - 1];
    const position = "position startpos" + (moves.length ? " moves " + moves.map(uci).join(" ") : "");
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        worker.onmessage = worker.onerror = this.#pending = null;
      };
      const finish = move => {
        cleanup();
        resolve(move);
      };
      const fail = () => {
        cleanup();
        this.stop();
        reject(new Error("Stockfish failed to return a legal move."));
      };
      let timeout = setTimeout(fail, 30000);
      this.#pending = finish;
      worker.onerror = fail;
      worker.onmessage = ({ data }) => {
        if (data === "uciok") {
          worker.postMessage("ucinewgame");
          worker.postMessage("isready");
        } else if (data === "readyok") {
          worker.postMessage("setoption name Skill Level value " + skill);
          worker.postMessage(position);
          worker.postMessage("go depth " + depth + " movetime " + ms);
        } else if (data.startsWith("bestmove ")) {
          const best = data.split(" ")[1];
          const move = legal.find(candidate => uci(candidate) === best);
          if (!move) return fail();
          // Search time counts toward the pause. Keep the reply cancellable via stop().
          const wait = playAt - performance.now();
          if (wait <= 0) return finish(move);
          clearTimeout(timeout);
          worker.onmessage = null;
          timeout = setTimeout(() => finish(move), wait);
        }
      };
      worker.postMessage(fresh ? "uci" : "isready");
    });
  }
}
