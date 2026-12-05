import { patchScheduledMessage } from './index.js'

export default function handler(req, res) {
  return patchScheduledMessage(req, res, req.query?.id)
}
