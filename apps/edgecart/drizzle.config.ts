import { defineConfig } from "drizzle-kit";

export default defineConfig({
    dialect: "sqlite",
    schema: ["../../packages/commerce-core/src/schemas"],
    out: "./drizzle/migrations",
});
