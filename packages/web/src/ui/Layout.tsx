import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useMatch } from "react-router-dom";
import { Settings } from "lucide-react";
import { Logo } from "./Logo.js";

export function Layout() {
  const match = useMatch("/campaigns/:campaignId/*");
  const id = match?.params.campaignId;
  const { pathname } = useLocation();
  const [last, setLast] = useState(id);
  useEffect(() => { if (id || pathname === "/") setLast(id); }, [id, pathname]);
  return (
    <>
      <header className="app-header">
        <div className="app-header-inner">
          <Link to="/" className="brand" aria-label="MasterAI · Все кампании">
            <Logo size={28} />
            <span className="brand-name">MasterAI</span>
          </Link>
          <nav className="app-nav" aria-label="Разделы">
            <NavLink to={id || last ? `/campaigns/${id ?? last}` : "/"}>Кампания</NavLink>
            <NavLink to="/systems">Системы</NavLink>
            <NavLink to="/music">Музыка</NavLink>
            <NavLink to="/settings" className="app-settings" aria-label="Настройки" title="Настройки"><Settings size={16} /></NavLink>
          </nav>
        </div>
      </header>
      <Outlet />
    </>
  );
}
