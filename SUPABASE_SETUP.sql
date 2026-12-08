-- QuizMaster: bảng Kho dùng chung + Mã mời động QR & 6 số (40s).
-- Dán toàn bộ vào Supabase → SQL Editor → Run.

create extension if not exists pgcrypto;

create table if not exists public.kho_items (
  group_code text not null,
  key        text not null,
  q          jsonb not null,
  a          jsonb,
  s          jsonb,
  updated_at timestamptz not null default now(),
  primary key (group_code, key)
);
create index if not exists kho_items_updated on public.kho_items (group_code, updated_at);
alter table public.kho_items enable row level security;

create or replace function public.kho_touch() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists kho_touch on public.kho_items;
create trigger kho_touch before insert or update on public.kho_items
  for each row execute function public.kho_touch();

-- Mã nhóm lấy từ header x-group-code; chỉ thấy và ghi được dòng thuộc đúng nhóm của mình.
create or replace function public.kho_group() returns text language sql stable as $$
  select coalesce(current_setting('request.headers', true)::json ->> 'x-group-code', '')
$$;

drop policy if exists kho_read   on public.kho_items;
drop policy if exists kho_insert on public.kho_items;
drop policy if exists kho_update on public.kho_items;
create policy kho_read   on public.kho_items for select to anon
  using (group_code = public.kho_group() and length(group_code) >= 8);
create policy kho_insert on public.kho_items for insert to anon
  with check (group_code = public.kho_group() and length(group_code) >= 8);
create policy kho_update on public.kho_items for update to anon
  using (group_code = public.kho_group()) with check (group_code = public.kho_group());

grant select, insert, update on public.kho_items to anon;

-- ===== Bảng bí mật TOTP 40s cho từng nhóm (RLS đóng hoàn toàn với client, chỉ qua hàm RPC) =====
create table if not exists public.kho_groups (
  group_code      text primary key,
  totp_secret_hex text not null,
  updated_at      timestamptz not null default now()
);
alter table public.kho_groups enable row level security;

-- Tính mã TOTP 6 chữ số (HMAC-SHA1, chu kỳ 40 giây)
create or replace function public.kho_totp_at(p_secret_hex text, p_counter bigint)
returns text language plpgsql immutable as $$
declare
  v_key    bytea := decode(p_secret_hex, 'hex');
  v_msg    bytea := decode(lpad(to_hex(p_counter), 16, '0'), 'hex');
  v_mac    bytea := extensions.hmac(v_msg, v_key, 'sha1');
  v_offset int   := get_byte(v_mac, 19) & 15;
  v_bin    bigint;
begin
  v_bin := ((get_byte(v_mac, v_offset) & 127)::bigint << 24)
         | ((get_byte(v_mac, v_offset + 1) & 255)::bigint << 16)
         | ((get_byte(v_mac, v_offset + 2) & 255)::bigint << 8)
         |  (get_byte(v_mac, v_offset + 3) & 255)::bigint;
  return lpad((v_bin % 1000000)::text, 6, '0');
end $$;

-- Chủ Kho đăng ký/cập nhật khóa TOTP cho nhóm hiện tại (gửi kèm header x-group-code)
create or replace function public.kho_register_totp(p_secret_hex text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_group text := public.kho_group();
begin
  if length(v_group) < 8 or p_secret_hex !~ '^[0-9a-fA-F]{32,64}$' then
    raise exception 'Khóa nhóm hoặc TOTP secret không hợp lệ.';
  end if;
  insert into public.kho_groups (group_code, totp_secret_hex, updated_at)
  values (v_group, lower(p_secret_hex), now())
  on conflict (group_code) do update
    set totp_secret_hex = excluded.totp_secret_hex,
        updated_at = now();
  return true;
end $$;

-- Thành viên đổi mã mời 6 số (hiệu lực 40 giây, cho phép lệch đồng hồ 5 giây đầu chu kỳ mới)
create or replace function public.kho_redeem_totp(p_code text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_clean  text   := regexp_replace(coalesce(p_code, ''), '\D', '', 'g');
  v_epoch  bigint := extract(epoch from now())::bigint;
  v_step   bigint  := v_epoch / 40;
  v_grace  boolean := (v_epoch % 40) < 5;
  v_found  text;
begin
  if length(v_clean) <> 6 then
    return '';
  end if;
  select g.group_code into v_found
  from public.kho_groups g
  where public.kho_totp_at(g.totp_secret_hex, v_step) = v_clean
     or (v_grace and public.kho_totp_at(g.totp_secret_hex, v_step - 1) = v_clean)
  order by g.updated_at desc
  limit 1;
  return coalesce(v_found, '');
end $$;

grant execute on function public.kho_register_totp(text) to anon;
grant execute on function public.kho_redeem_totp(text) to anon;
