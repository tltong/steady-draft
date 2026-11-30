declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    STEADY_PIN_KEY?: string;
    STEADY_DIET_RULES?: string;
    OPENAI_API_KEY?: string;
    BUCKET?: R2Bucket;
  }
}
