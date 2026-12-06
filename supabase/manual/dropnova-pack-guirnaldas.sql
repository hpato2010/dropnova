-- Ejecutar únicamente en el proyecto Supabase utilizado por dropnova.cl.
-- No crea pedidos, no modifica el stock del proveedor y no altera productos existentes.
-- El stock de 1 pack es el cupo inicial del catálogo, no el stock informado por Dropi.
begin;
lock table public.productos in share row exclusive mode;

insert into public.productos
  (slug, nombre, descripcion, categoria, precio, stock, activo)
select
  'pack-2-guirnaldas-solares-10-m',
  'Pack de 2 guirnaldas solares de 10 m',
  'Dos guirnaldas solares de 10 metros y 10 ampolletas cada una. Precio total con despacho incluido solo en La Serena y Coquimbo. Pago al recibir. Solicitud sujeta a confirmación de cobertura y disponibilidad.',
  'Hogar',
  24990,
  1,
  true
where not exists (
  select 1 from public.productos where slug = 'pack-2-guirnaldas-solares-10-m'
);

select slug, nombre, precio, stock, activo
from public.productos
where slug = 'pack-2-guirnaldas-solares-10-m';
commit;
