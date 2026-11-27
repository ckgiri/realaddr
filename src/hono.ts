import { getClientIp, type ClientIpOptions, type HonoContextLike } from './client-ip';
import { compileTrust } from './trust';

/** Options for {@link honoClientIp}. */
export interface HonoClientIpOptions extends ClientIpOptions {
  /** The context variable to set. Default: `'clientIp'`. */
  key?: string;
}

/** The smallest part of a Hono `Context` the middleware needs. */
export interface HonoMiddlewareContext extends HonoContextLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  set: (key: any, value: any) => void;
}

/** The middleware function returned by {@link honoClientIp}. */
export type HonoClientIpMiddleware = (c: HonoMiddlewareContext, next: () => Promise<void>) => Promise<void>;

/**
 * Hono middleware that stores the client IP address in the context, so you
 * can read it with `c.get('clientIp')`.
 *
 * Takes the same options as `getClientIp()`, plus `key` to use another
 * variable name. Invalid options throw when you create the middleware.
 *
 * @example
 * import { honoClientIp } from 'realaddr/hono'
 * const app = new Hono<{ Variables: { clientIp: string | undefined } }>()
 * app.use(honoClientIp({ trust: 'cloudflare' }))
 * app.get('/', (c) => c.text(c.get('clientIp') ?? 'unknown'))
 */
export function honoClientIp(options: HonoClientIpOptions = {}): HonoClientIpMiddleware {
  compileTrust(options.trust);
  const { key = 'clientIp', ...ipOptions } = options;
  return async (c, next) => {
    c.set(key, getClientIp(c, ipOptions));
    await next();
  };
}
