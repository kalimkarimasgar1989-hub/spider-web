// Spider Web settings.
// Leave CLOUD_API empty to run the AI fully inside the visitor's browser (free, private).
// Later, put your Cloudflare Worker URL here (it keeps your Groq / Gemini key secret),
// e.g. "https://spider-api.<your-name>.workers.dev/v1/chat/completions".
window.SPIDER_CONFIG = {
  CLOUD_API: "https://spider-api.kalimkarimasgar1989.workers.dev/v1/chat/completions",
  CLOUD_MODEL: "llama-3.3-70b-versatile",
  OWNER: "Mohammed Kalim"
};
