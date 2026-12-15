// Startup file for cPanel "Setup Node.js App" (Phusion Passenger).
// Passenger loads the startup file with require(), which cannot load server.ts
// (TypeScript, ES module) directly; this CommonJS file imports it instead.
import('./server.ts').catch((err) => {
  console.error('Neonage CRM failed to start:', err);
  process.exit(1);
});
