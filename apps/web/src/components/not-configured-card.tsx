import { Link } from "@tanstack/react-router";
import { Button } from "@arca-sdk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@arca-sdk/ui/components/card";

/** What every page shows until the ARCA credentials are loaded. */
export function NotConfiguredCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Falta configurar ARCA</CardTitle>
        <CardDescription>
          Antes de emitir facturas hay que cargar el CUIT, el punto de venta,
          el certificado y la clave privada.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button render={<Link to="/settings" />}>Ir a Configuración</Button>
      </CardContent>
    </Card>
  );
}
