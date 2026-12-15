-- Referencia interna da tentativa de pagamento Pix no checkout da C7Drop.
alter table public.dropship_orders
  add column if not exists payment_reference text;

notify pgrst, 'reload schema';
