/**
 * Entry for the Vitest Workers pool. Integration tests import services
 * directly; this handler only satisfies the Worker `fetch` contract.
 */
export default {
  fetch(): Response {
    return new Response("ok");
  },
};
