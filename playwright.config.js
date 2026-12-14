import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:18976";
export default defineConfig({
  testDir: "./src/test/browser",
  workers: 1,
  use: { baseURL, reducedMotion: "reduce" },
  projects: ["chromium", "firefox", "webkit"].map(browserName => ({ name: browserName, use: { browserName } })),
  webServer: {
    command: "java -jar build/libs/Chess-0.0.1-SNAPSHOT.jar --server.address=127.0.0.1 --server.port=18976 --app.rooms.directory=build/browser-rooms",
    env: process.env.CHESS_TEST_JDBC_URL ? {
      CHESS_JDBC_URL: process.env.CHESS_TEST_JDBC_URL,
      CHESS_JDBC_USER: process.env.CHESS_TEST_USER,
      CHESS_JDBC_PASSWORD: process.env.CHESS_TEST_PASSWORD
    } : { CHESS_JDBC_URL: "false" },
    url: baseURL,
    reuseExistingServer: false
  }
});
