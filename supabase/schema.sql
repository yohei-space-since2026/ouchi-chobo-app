-- おうち帳簿用テーブル（既存の燃費記録アプリのテーブルとは kakeibo_ 接頭辞で分離）

create table if not exists kakeibo_categories (
  id bigint generated always as identity primary key,
  name text not null unique,
  color text not null,
  sort_order int not null default 0
);

create table if not exists kakeibo_methods (
  id bigint generated always as identity primary key,
  name text not null unique,
  sort_order int not null default 0
);

create table if not exists kakeibo_budgets (
  category_name text primary key references kakeibo_categories(name) on delete cascade,
  amount integer not null default 0
);

create table if not exists kakeibo_expenses (
  id bigint generated always as identity primary key,
  date date not null,
  amount integer not null,
  category text not null,
  method text not null,
  who text,
  memo text,
  created_at timestamptz not null default now()
);

create index if not exists kakeibo_expenses_date_idx on kakeibo_expenses (date);

-- RLS を有効化し、ポリシーは一切作らない
-- （= anon/authenticated 経由の直接アクセスは全拒否。
--    サーバー側の service_role キーだけが RLS をバイパスしてアクセスできる）
alter table kakeibo_categories enable row level security;
alter table kakeibo_methods    enable row level security;
alter table kakeibo_budgets    enable row level security;
alter table kakeibo_expenses   enable row level security;

-- 初期データ
insert into kakeibo_categories (name, color, sort_order) values
  ('食費', '#8FA888', 1),
  ('外食費', '#D4A94A', 2),
  ('日用品費', '#7B98AC', 3),
  ('娯楽費', '#C1694F', 4),
  ('医療費', '#A79CB0', 5),
  ('交通費', '#C98C82', 6)
on conflict (name) do nothing;

insert into kakeibo_methods (name, sort_order) values
  ('現金', 1),
  ('楽天Pay', 2),
  ('その他', 3)
on conflict (name) do nothing;

insert into kakeibo_budgets (category_name, amount) values
  ('食費', 60000),
  ('外食費', 15000),
  ('日用品費', 10000),
  ('娯楽費', 10000),
  ('医療費', 5000),
  ('交通費', 8000)
on conflict (category_name) do nothing;

-- ============================================================
-- 追記（2026-08 update）: 既存プロジェクトにも安全に再実行できます
-- ============================================================

-- 支出：お店の名前とメモを分けて記録
alter table kakeibo_expenses add column if not exists store text;

-- 月次収支（収入・固定費）
create table if not exists kakeibo_budget_items (
  id bigint generated always as identity primary key,
  month text not null,                          -- 'YYYY-MM'
  type text not null check (type in ('income','fixed')),
  label text not null,
  amount integer not null default 0,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists kakeibo_budget_items_month_idx on kakeibo_budget_items (month);

alter table kakeibo_budget_items enable row level security;
-- ポリシーは作らない（service_role / secret key だけがRLSをバイパスしてアクセスできる）

-- ============================================================
-- 追記（2026-08 update その2）: 支出を固定費/変動費に分け、
-- 手残りの内訳（現金・銀行口座など）も管理できるようにする
-- ============================================================
alter table kakeibo_budget_items drop constraint if exists kakeibo_budget_items_type_check;
alter table kakeibo_budget_items add constraint kakeibo_budget_items_type_check
  check (type in ('income','fixed','variable','asset'));

-- ============================================================
-- 追記（2026-08 update その3）: 登録者マスタ（自分・妻を自由に追加編集削除できるように）
-- ============================================================
create table if not exists kakeibo_registrants (
  id bigint generated always as identity primary key,
  name text not null unique,
  sort_order int not null default 0
);
alter table kakeibo_registrants enable row level security;
-- ポリシーは作らない（service_role / secret key だけがRLSをバイパスしてアクセスできる）
-- 初期データは投入しない。登録者は「設定」画面から自由に追加してください。

-- ============================================================
-- 追記（2026-08 update その4）: 支出を「固定費（定額）」「固定費（変動）」「変動費」の3種類に分割
-- 既存の 'variable' は「固定費（変動）」として扱いを継続（データ移行不要）。
-- 新しく本当の「変動費」用に discretionary を追加。
-- ============================================================
alter table kakeibo_budget_items drop constraint if exists kakeibo_budget_items_type_check;
alter table kakeibo_budget_items add constraint kakeibo_budget_items_type_check
  check (type in ('income','fixed','variable','discretionary','asset'));

-- ============================================================
-- 追記（2026-08 update その5）: 固定費・変動費の項目を「集計から除外」できるように
-- （カード引き落とし額など、他の項目と二重計上になるものを除外するため）
-- ============================================================
alter table kakeibo_budget_items add column if not exists excluded boolean not null default false;


-- ============================================================
-- 追記（2026-12 update）: 医療費控除用の医療費記録
--   家計簿で「医療費」を記入したときに、受診者・医療機関・交通費なども同時に記録する
-- ============================================================

-- 医療機関マスタ（片道の運賃を大人・子供別に登録しておくと、交通費を自動計算する）
create table if not exists kakeibo_medical_providers (
  id bigint generated always as identity primary key,
  name text not null unique,
  fare_adult integer not null default 0,        -- 片道の運賃（大人1人分）
  fare_child integer not null default 0,        -- 片道の運賃（子供1人分）
  transport text not null default '公共交通機関'
    check (transport in ('公共交通機関','タクシー','車・徒歩など')),
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

-- 受診者（生計を一にする家族）。交通費は料金区分で計算する
--   大人 / 子供（小学生）/ 未就学児（大人の付き添いがあれば無料）
create table if not exists kakeibo_medical_patients (
  id bigint generated always as identity primary key,
  name text not null unique,
  fare_type text not null default '大人' check (fare_type in ('大人','子供','未就学児')),
  sort_order int not null default 0
);
-- 初回だけ、登録者（自分・妻など）を受診者の初期値としてコピーする
insert into kakeibo_medical_patients (name, sort_order)
  select name, sort_order from kakeibo_registrants
on conflict (name) do nothing;

-- 医療費の記録（1回の支払い＝1行）
create table if not exists kakeibo_medical_records (
  id bigint generated always as identity primary key,
  expense_id bigint references kakeibo_expenses(id) on delete cascade, -- 家計簿側の支出（家計簿で消すと一緒に消える。0円の受診はなし）
  paid_on date not null,                        -- 支払日（何年分かはこの日付で決まる）
  patient text not null,                        -- 医療を受けた人
  provider_id bigint references kakeibo_medical_providers(id) on delete set null,
  provider_name text not null,                  -- 病院・薬局などの名称（マスタ削除後も残るよう名前も保持）
  visit_type text not null default '診察・治療'
    check (visit_type in ('診察・治療','歯科','調剤薬局','予防接種','健康診断・人間ドック','その他')),
  kubun text not null default '診療・治療'
    check (kubun in ('診療・治療','医薬品購入','介護保険サービス','その他の医療費')),
  amount integer not null default 0,            -- 支払った医療費
  reimbursed integer not null default 0,        -- うち保険などで補填される金額
  transport_amount integer not null default 0,  -- 通院の交通費（往復・付添人込み）
  round_trip boolean not null default true,
  companions integer not null default 0,        -- 付添人の人数（大人料金で計算）
  in_notice boolean not null default false,     -- 医療費通知（マイナポータル）に載っている分
  excluded boolean not null default false,      -- 医療費控除の対象外
  treatment_followed boolean not null default false, -- 健診で異常→治療につながった
  memo text,
  created_at timestamptz not null default now()
);
create index if not exists kakeibo_medical_records_paid_on_idx on kakeibo_medical_records (paid_on);
create unique index if not exists kakeibo_medical_records_expense_idx on kakeibo_medical_records (expense_id);

alter table kakeibo_medical_providers enable row level security;
alter table kakeibo_medical_patients  enable row level security;
alter table kakeibo_medical_records   enable row level security;
-- ポリシーは作らない（service_role / secret key だけがRLSをバイパスしてアクセスできる）
