import type { ReactNode } from "react";
import { logoutConsole } from "@/app/console/actions";
import { consoleProducts } from "@/lib/console/products";

/**
 * The console's top bar.
 *
 * Each product is a nav option that leaves the console for that product's own
 * app, so the console stays a thin aggregator. The current host is the console
 * itself, so the first entry is inert home rather than a link to a route the
 * host rewrites anyway.
 */
export function ConsoleNav({ children }: { children?: ReactNode }) {
  const products = consoleProducts();

  return (
    <header className="appv2-bar">
      <div className="appv2-inner">
        <span className="brand" aria-label="Platform console">
          Platform
        </span>

        <nav className="appv2-nav" aria-label="Products">
          <a href="/console" className="active" aria-current="page">
            Console
          </a>
          {products.map((product) => (
            <a
              key={product.id}
              href={`/api/sso/start?product=${product.id}`}
              title={product.description}
            >
              {product.name}
            </a>
          ))}
        </nav>

        <div className="appv2-user">
          {children}
          <a
            className="small muted"
            href="/api/sso/start?product=MyLittleBA&next=%2Fsettings%2Fsecurity"
          >
            Password
          </a>
          <form action={logoutConsole}>
            <button className="link-button" type="submit">
              Sign out
            </button>
          </form>
        </div>
      </div>
    </header>
  );
}
