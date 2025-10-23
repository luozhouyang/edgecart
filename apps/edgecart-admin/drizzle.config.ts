import { defineConfig } from "drizzle-kit";

export default defineConfig({
    dialect: "postgresql",
    schema: ["./src/db/schemas"],
    out: "./drizzle/migrations",
    dbCredentials: {
        url: process.env.POSTGRES_CONNECTION_URL!,
    }
});
