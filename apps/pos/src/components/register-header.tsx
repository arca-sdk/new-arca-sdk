import { Link } from "@tanstack/react-router";
import { useClerk } from "@clerk/tanstack-react-start";
import {
  BadgePercent,
  CircleHelp,
  LogOut,
  Menu,
  Package,
  ReceiptText,
  Settings,
  Tag,
} from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLinkItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@arca-sdk/ui/components/dropdown-menu";
import { EnvironmentBadge } from "#/components/environment-badge.tsx";

/**
 * The register's title bar. The screen is shared with the customer, so the
 * back-office pages (comprobantes, catálogo, etiquetas, configuración) and
 * the sign-out sit behind one menu button instead of a navigation row, and
 * the only other control is the help key.
 */
export function RegisterHeader({
  onHelp,
  helpLabel,
}: {
  /** Opens the cheat sheet; available while the register is open. */
  onHelp?: () => void;
  /** The help chord as shown to the cashier (e.g. "F1"). */
  helpLabel?: string;
}) {
  const clerk = useClerk();
  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-4">
      <div className="flex items-center gap-3">
        <span className="text-sm font-semibold tracking-tight">
          Caja · POS ARCA
        </span>
        <EnvironmentBadge />
      </div>
      <div className="flex items-center gap-1">
        {onHelp && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Ayuda"
            title={helpLabel ? `Ayuda (${helpLabel})` : "Ayuda"}
            onClick={onHelp}
          >
            <CircleHelp />
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button variant="ghost" size="icon-sm" />}
            aria-label="Menú"
          >
            <Menu />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuLinkItem render={<Link to="/history" />}>
              <ReceiptText />
              Comprobantes
            </DropdownMenuLinkItem>
            <DropdownMenuLinkItem render={<Link to="/catalog" />}>
              <Package />
              Catálogo
            </DropdownMenuLinkItem>
            <DropdownMenuLinkItem render={<Link to="/promotions" />}>
              <BadgePercent />
              Promociones
            </DropdownMenuLinkItem>
            <DropdownMenuLinkItem render={<Link to="/labels" />}>
              <Tag />
              Etiquetas
            </DropdownMenuLinkItem>
            <DropdownMenuLinkItem render={<Link to="/settings" />}>
              <Settings />
              Configuración
            </DropdownMenuLinkItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => void clerk.signOut({ redirectUrl: "/sign-in" })}
            >
              <LogOut />
              Cerrar sesión
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
