# Geovisor POT Montenegro

Sitio estático (MapLibre GL + PMTiles). No necesita servidor de mapas: basta un hosting estático que soporte
peticiones por rangos (GitHub Pages, Netlify, Cloudflare Pages, S3...).

## Estructura
- `index.html`, `app.js`, `style.css`: visor.
- `config.json`: árbol de grupos/capas, nombres visibles (`label`), simbología (`style`), capas encendidas al abrir (`defaultOn`), capas del buscador (`predial`). Se puede editar a mano: cambiar `label`, colores o etiquetas de categorías.
- `data/*.pmtiles`: una capa por archivo, reproyectada a EPSG:4326. `data/search_*.json`: índice del buscador predial (npn).
- `lib/`: MapLibre GL 4.7.1 y PMTiles 3.2.1 (copias locales).

## Probar en local
No funciona abriendo el archivo con doble clic. Use un servidor con soporte de rangos, por ejemplo:
`npx http-server . -p 8080` y abra http://localhost:8080

## Enlaces directos
La URL guarda las capas encendidas: `.../#capas=id1,id2` (los id están en config.json).
