import { getClientIp, type ClientIpOptions, type NodeRequestLike } from './client-ip';
import { compileTrust } from './trust';

/** Options for {@link expressClientIp}. */
export interface ExpressClientIpOptions extends ClientIpOptions {
  /** The property set on `req`. Default: `'clientIp'`. */
  property?: string;
}

/** The middleware function returned by {@link expressClientIp}. Works with Express 4 and 5, Connect and Node.js `http`. */
export type ExpressClientIpMiddleware = (req: NodeRequestLike, res: unknown, next: (err?: unknown) => void) => void;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** The client IP address set by realaddr's `expressClientIp()` middleware. */
      clientIp?: string | undefined;
    }
  }
}

/**
 * Express middleware that sets `req.clientIp` on every request.
 *
 * Takes the same options as `getClientIp()`, plus `property` to use another
 * name. Invalid options throw when you create the middleware, not on the
 * first request.
 *
 * @example
 * import { expressClientIp } from 'realaddr/express'
 * app.use(expressClientIp({ trust: 1 }))
 * app.get('/', (req, res) => res.send(req.clientIp))
 */
export function expressClientIp(options: ExpressClientIpOptions = {}): ExpressClientIpMiddleware {
  compileTrust(options.trust);
  const { property = 'clientIp', ...ipOptions } = options;
  return (req, _res, next) => {
    try {
      (req as unknown as Record<string, unknown>)[property] = getClientIp(req, ipOptions);
    } catch (err) {
      next(err);
      return;
    }
    next();
  };
}
