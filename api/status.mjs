import { handleStatus } from '../server.mjs';

export const config = { maxDuration: 10 };

export default async function status(req, res) {
  return handleStatus(req, res);
}
