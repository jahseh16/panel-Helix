# Dashboard Helix & NeonCut

Backend Node.js + Express y panel web oscuro para los avisos y las métricas anónimas que envían las apps
Android a través de `DashboardHook.kt`. Guarda todo en archivos JSON/JSONL dentro de `data/` (sin base de datos).

## Contrato que implementa

Las rutas se montan en la raíz **y** bajo `/api`, porque `DASHBOARD_URL` se compila como `https://tu-servidor/api`.

| Método | Ruta | Uso |
| --- | --- | --- |
| `POST` | `/events` | Eventos de uso: `{appId, versionName, installId, platform, sdk, hour, event, props}` → `204` |
| `POST` | `/errors` | Errores: los mismos campos + `{fatal, where, type, message, stack}` → `204` |
| `GET` | `/notices?appId=…&version=…[&installId=…]` | Avisos activos, con `ETag`/`304` |
| `GET` | `/health` | Comprobación rápida |

`/notices` devuelve un array `[{id, title, body, level, url?, minVersion?, maxVersion?, expiresAt?}]`.
El `ETag` se calcula por `appId` + `version` + `installId`, así que Helix y NeonCut nunca comparten caché.

> **Avisos por installId:** el hook actual no envía el `installId` al pedir avisos, solo al reportar
> eventos y errores. Un aviso dirigido a un installId concreto solo se entrega si el cliente añade
> `&installId=…` a la petición de `/notices`. Para que llegue a todos, deja ese campo vacío.
> Los avisos se cachean en el móvil: un cambio se ve como máximo en la siguiente consulta (10 min o al abrir la app).

## Correr en local (puerto 4500)

```bash
cd /media/zerotwo/0FBD-0234/dashboard
npm install
cp .env.example .env          # pon tu ADMIN_PASSWORD
npm start                     # http://localhost:4500
```

`npm run dev` arranca con recarga automática. Si no defines `ADMIN_PASSWORD`, la consola imprime una
contraseña temporal en cada arranque.

Para que la app Android lo use en pruebas necesitas HTTPS (el hook descarta URLs sin TLS): publica el
servidor detrás de un túnel o de nginx con certificado y compila con
`-Pdashboard.enabled=true -Pdashboard.url=https://tu-dominio/api`.

## Desplegar en un VPS Ubuntu con PM2

```bash
# 1. Node 22+ (necesario para --env-file-if-exists)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs nginx

# 2. Subir el proyecto (git clone o rsync) y entrar en la carpeta
cd ~/dashboard
npm install --omit=dev

# 3. Configuración
cp .env.example .env
nano .env                     # ADMIN_PASSWORD y ADMIN_SECRET (openssl rand -hex 32)

# 4. Arrancar con PM2
sudo npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup                   # ejecuta el comando que imprima

# 5. nginx + HTTPS (el hook exige https)
sudo nano /etc/nginx/sites-available/dashboard
```

```nginx
server {
    server_name panel.tu-dominio.com;

    location / {
        proxy_pass http://127.0.0.1:4500;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/dashboard /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d panel.tu-dominio.com
```

El panel queda en `https://panel.tu-dominio.com` y los endpoints del móvil en
`https://panel.tu-dominio.com/api/...`.

Comandos útiles: `pm2 logs dashboard`, `pm2 restart dashboard`, `pm2 status`.

## Etiquetas de las apps

`data/apps.json` traduce `applicationId` a nombre legible. Helix viene configurado
(`com.aistudio.devmatrix.hcwypt`). Añade el de NeonCut cuando lo conozcas:

```json
{
  "com.aistudio.devmatrix.hcwypt": "Helix",
  "com.tuempresa.neoncut": "NeonCut"
}
```

Mientras no esté, puedes escribir el `appId` a mano en el campo "Otro appId" del formulario de avisos.

## Datos y mantenimiento

- `data/notices.json`: avisos (se reescribe de forma atómica).
- `data/events.jsonl` y `data/errors.jsonl`: append-only; al pasar de 8 MB se rotan a `.1` y se pierde la copia anterior.
- `data/apps.json`: etiquetas.
- Copia de seguridad: basta con `tar czf backup.tgz data/ .env`.

## Endpoints del panel

Todos bajo `/api/admin`, con `Authorization: Bearer <token>` salvo `/login` y `/session`:
`/overview`, `/feed`, `/installs`, `/apps`, `/notices` (`GET`/`POST`), `/notices/:id` (`PATCH`/`DELETE`).
