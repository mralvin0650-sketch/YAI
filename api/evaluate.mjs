import { handleEvaluate } from '../server.mjs';

export const config = { maxDuration: 120 };

export default async function evaluate(req, res) {
  return handleEvaluate(req, res);
}
