import { BrowserPilot } from "../src/sdk.js";

const result = await BrowserPilot.run({
  url: "https://the-internet.herokuapp.com/login",
  goal: "Enter username tomsmith, enter password SuperSecretPassword!, and click Login",
  expectedText: "You logged into a secure area!",
  model: process.env.LLM_MODEL ?? "openai/gpt-oss-20b",
  apiKey: process.env.LLM_API_KEY!,
  baseUrl: process.env.LLM_BASE_URL ?? "https://api.groq.com/openai/v1",
  onEvent: (event) => console.log("browserpilot", event),
});

console.log(JSON.stringify(result, null, 2));
