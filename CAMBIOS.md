# Cambios — versión 1.5.0

## Programa para PC y página de descargas
- Nueva página **`/descargar.html`** (como la de Zoom): detecta Windows, Mac o celular y ofrece el botón correcto.
  También aparece un enlace en la pantalla de inicio de sesión.
- **Programa de escritorio** (carpeta `desktop/`, Electron) para Windows (`.exe`) y Mac (`.dmg`): ventana propia,
  ícono en el escritorio y el menú Inicio, menú en español, impresión de tickets y la misma función sin internet.
  No guarda contraseñas de la base de datos; solo la dirección del servidor.
- Los instaladores se generan y publican solos en GitHub Releases con la acción **Instaladores de escritorio**.
- El sistema ya no pide la contraseña cada vez que se abre mientras la sesión siga vigente (máximo 12 horas).

# Cambios — versión 1.4.0

## Trabajo sin internet
- Si se cae el internet se puede **seguir vendiendo en el Punto de Venta** y **agregar, editar o eliminar
  registros** en las tablas (productos, clientes, órdenes, etc.). Todo se guarda en el equipo.
- Al volver la conexión se envía solo, en el mismo orden en que se hizo. Arriba aparece un indicador:
  *Sin internet · 3 pendientes* → *Sincronizando* → desaparece cuando todo llegó.
- **No se pisan cambios de otros usuarios:** cada cambio se aplica sobre los datos más nuevos del servidor
  (antes se reemplazaba la tabla completa).
- **No se duplica nada:** cada venta y cada cambio lleva un código único; si se envía dos veces, el
  servidor lo ignora la segunda vez.
- Las ventas sin internet imprimen un ticket con **folio provisional** (`OFF-XXXXXX`). Al sincronizar
  reciben su folio y factura definitivos, con la **fecha real** de la venta, y en Notas de Venta queda la
  referencia provisional.
- Si un cambio no se puede aplicar (por ejemplo, otro usuario borró ese registro), se avisa y queda en una
  lista para revisarlo; los demás cambios sí se envían.
- Siguen requiriendo internet: iniciar sesión, corregir o cancelar notas, aprobar usuarios, permisos y
  reportes contables.
- La sesión ya no se cierra sola cuando se pierde la conexión.

# Cambios — versión 1.3.0

## App instalable
- El sistema ahora se instala como **app** (PWA) desde Chrome, Edge o Safari: botón **Instalar app**,
  ícono propio en escritorio/celular, ventana propia y accesos directos a Punto de Venta, Notas de Venta y
  Comparativo.
- Se actualiza sola cada vez que se publica una versión nueva; nadie tiene que reinstalar.
- Si no hay internet muestra una pantalla de "Sin conexión" en lugar de un error del navegador.
- Los datos nunca se guardan en el equipo: siempre se leen y guardan en el servidor.

# Cambios — versión 1.2.0

## Funciones nuevas

### Notas de venta corregibles (Ventas → Notas de Venta)
Cuando un cajero se equivoca, la nota **se corrige**: no se borra ni se rehace a mano.

- Cada cobro del **Punto de Venta** genera una nota con folio consecutivo (`NV-2026-000001`), descuenta
  existencias, registra la salida en el **Kardex** y emite la **factura**, todo en una sola operación del
  servidor (si algo falla, no se guarda nada a medias).
- El ticket se puede ver e **imprimir** (formato de 80 mm) al cobrar y en cualquier momento después.
- **Corregir**: cambiar cantidades, precios, agregar o quitar telas, cliente o forma de pago. Es obligatorio
  escribir el motivo. El inventario, el Kardex y la factura se ajustan **solo por la diferencia**.
- **Cancelar**: devuelve todo al inventario y deja la factura como *Anulada*.
- **Historial**: cada nota guarda todas sus versiones con quién, cuándo, por qué y qué cambió. El ticket
  reimpreso dice *NOTA CORREGIDA · VERSIÓN N* o *NOTA CANCELADA*. También queda en la Bitácora.
- **Permisos**: vender requiere *Registrar* en Punto de Venta; corregir requiere *Editar* en Notas de Venta;
  cancelar requiere *Eliminar* (por defecto solo el Administrador, como la autorización de un supervisor).
- El precio de venta lo toma el servidor del catálogo de Inventarios: no se puede alterar desde el navegador.
- En el Punto de Venta ya se pueden vender **metros con decimales** (ej. 2.5 m).

### Comparativo de inventario (Inventarios → Comparativo)
- Agrupa por **día, semana o mes** y elige el rango de fechas que quieras.
- Compara contra el **periodo anterior** o contra el **primer periodo** del rango.
- Muestra existencias por tela, el cambio (cantidad y %), el valor del inventario, una gráfica por periodo
  y lo **vendido** en cada periodo (según las notas del Punto de Venta).
- Filtros por categoría y por tela, y exportación a CSV (Excel).
- El sistema guarda una foto del inventario cada día que hay movimientos. El historial empieza el día en
  que se instala esta versión; los periodos anteriores aparecen como "Sin datos".

## Errores corregidos

- **Pérdida de datos con más de 500 registros**: el servidor solo devolvía los primeros 500 y el siguiente
  guardado borraba el resto. Ahora se leen y guardan hasta 20,000 registros por sección.
- **El Punto de Venta no descontaba inventario** ni registraba el Kardex.
- **Reportes Globales** mostraba el error *"currentView.columns is not iterable"*.
- **Modo local sin Supabase** (`SUPABASE_DB_URL=local`): no se podía iniciar sesión.
- Usuarios con permiso **solo de consulta** podían sobrescribir datos de una sección.
- Métricas de **Proveedores** sumaban el plazo de crédito ("30 días") como si fuera saldo por pagar.
- **Margen objetivo promedio** (Costos) usaba la columna de descuento máximo.
- Eliminar un registro no pedía **confirmación**.
- Las órdenes y recepciones creadas desde flujos usaban números aleatorios (`OC-2026-4821`) en lugar del
  consecutivo.
- En el Punto de Venta, el cliente y la forma de pago se reiniciaban al agregar otra tela.
- Reportes contables abrían en *enero 2026* en lugar del mes actual.
- La Bitácora mostraba códigos internos (`AUTH_LOGIN_SUCCESS`) en lugar de descripciones.

## Vistas corregidas

- En celular **no aparecía el botón de cerrar sesión** ni el usuario.
- En celular, Bitácora, Catálogos y las barras de filtros dejaban grandes espacios vacíos.
- El ícono de búsqueda era una flecha (›) en lugar de una lupa.
- El menú lateral no tenía **Costos** ni **Reportes** (solo se llegaba desde el Dashboard).

## Publicación

- `render.yaml`: publicación como página web con HTTPS y actualizaciones automáticas.
- `INICIAR-WINDOWS.bat` e `iniciar.sh`: instalación en una PC con doble clic.
- Guía paso a paso en `DESPLIEGUE.md`. `/api/health` ahora muestra la versión publicada.
