import { Button } from "./button.tsx"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "./card.tsx"

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function QueryLoading({ label }: { label?: string }) {
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {label ?? "Cargando…"}
    </p>
  )
}

function QueryError({
  error,
  onRetry,
  children,
}: {
  error: unknown
  onRetry?: () => void
  children?: React.ReactNode
}) {
  return (
    <div className="flex flex-col items-start gap-2">
      <p role="alert" className="text-sm text-destructive">
        {errorMessage(error)}
      </p>
      {children}
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Reintentar
        </Button>
      ) : null}
    </div>
  )
}

function RouteErrorFallback({
  error,
  reset,
}: {
  error: unknown
  reset: () => void
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Algo salió mal</CardTitle>
        <CardDescription role="alert">{errorMessage(error)}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" onClick={reset}>
          Reintentar
        </Button>
      </CardContent>
    </Card>
  )
}

function RouteNotFound() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Página no encontrada</CardTitle>
        <CardDescription>
          La dirección no existe o ya no está disponible.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" render={<a href="/" />}>
          Volver al inicio
        </Button>
      </CardContent>
    </Card>
  )
}

export { QueryLoading, QueryError, RouteErrorFallback, RouteNotFound }
