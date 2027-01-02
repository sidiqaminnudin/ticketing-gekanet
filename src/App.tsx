import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  LayoutDashboard,
  Ticket as TicketIcon,
  Users,
  Settings,
  LogOut,
  Plus,
  CheckCircle2,
  Clock,
  AlertCircle,
  ChevronRight,
  Filter,
  Edit3,
  Search,
  Menu,
  X,
  Maximize,
  Phone,
  MapPin,
  User as UserIcon,
  Calendar,
  FileText,
  Paperclip,
  Download,
  Trash2,
  Eye,
  EyeOff,
  Map as MapIcon,
  List,
  Layers,
  RefreshCw,
  Loader2,
  CheckCircle
} from 'lucide-react';
import { MapContainer, TileLayer, Marker, Popup } from 'react-leaflet';
import L from 'leaflet';
// @ts-ignore — Vite handles CSS imports; no TypeScript declaration needed
import 'leaflet/dist/leaflet.css';

// Fix Leaflet default icon issue
// @ts-ignore
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
});
import { motion, AnimatePresence } from 'motion/react';
import { format, startOfMonth, endOfMonth, isWithinInterval, parseISO, differenceInMinutes, subMonths } from 'date-fns';
import * as XLSX from 'xlsx';
import { cn } from './lib/utils';
import api from './lib/api';
import { AuthProvider, useAuth } from './context/AuthContext';
import { User, Ticket, TicketType, TicketStatus, UserRole, AppSettings, Customer, CustomerHistory, BillingSource, ProblematicCustomer, LocationCandidate } from './types';

// --- Components ---

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('UI Error:', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white rounded-2xl border border-red-100 shadow-sm p-8 text-center">
            <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />
            <h1 className="text-lg font-bold text-gray-900 mb-2">Terjadi kesalahan pada tampilan</h1>
            <p className="text-sm text-gray-500 mb-4 break-words">{this.state.error.message}</p>
            <button
              onClick={() => { this.setState({ error: null }); window.location.reload(); }}
              className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 transition-colors"
            >
              Muat ulang
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const Button = ({ className, variant = 'primary', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' }) => {
  const variants = {
    primary: 'bg-blue-600 text-white hover:bg-blue-700',
    secondary: 'bg-gray-100 text-gray-900 hover:bg-gray-200',
    outline: 'border border-gray-300 bg-transparent hover:bg-gray-50',
    ghost: 'hover:bg-gray-100 text-gray-600',
    danger: 'bg-red-600 text-white hover:bg-red-700',
  };
  return (
    <button
      className={cn('px-4 py-2 rounded-lg font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2', variants[variant], className)}
      {...props}
    />
  );
};

const Input = ({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) => (
  <input className={cn('w-full px-4 py-2 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all', className)} {...props} />
);

const Textarea = ({ className, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea
    className={cn('w-full px-4 py-2 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all min-h-[80px]', className)}
    {...props}
  />
);

const Select = ({ className, children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) => (
  <select className={cn('w-full px-4 py-2 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white', className)} {...props}>
    {children}
  </select>
);

const Card = ({ children, className, onClick }: { children: React.ReactNode; className?: string; onClick?: () => void }) => (
  <div onClick={onClick} className={cn('bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden', className)}>{children}</div>
);

const Badge = ({ children, variant = 'default', className }: { children: React.ReactNode; variant?: 'default' | 'success' | 'warning' | 'info' | 'danger'; className?: string }) => {
  const variants = {
    default: 'bg-gray-100 text-gray-600',
    success: 'bg-green-100 text-green-700',
    warning: 'bg-yellow-100 text-yellow-700',
    info: 'bg-blue-100 text-blue-700',
    danger: 'bg-red-100 text-red-700',
  };
  return <span className={cn('px-2 py-0.5 rounded-full text-xs font-semibold uppercase tracking-wider', variants[variant], className)}>{children}</span>;
};

// --- Integrasi eBilling: autocomplete pelanggan, tag billing, riwayat ---

// Koordinat pelanggan dari eBilling bisa berbentuk "lat, lng", koma desimal
// ("-7,123456, 110,123456"), atau link Google Maps yang mengandung koordinat.
// Validasi ketat: dalam rentang bumi, bukan 0,0. Link pendek tanpa koordinat
// (maps.app.goo.gl) mengembalikan null — linknya tetap dipakai apa adanya
// oleh locationUrlFromCoordinates dan diverifikasi lewat tombol Check.
function parseCustomerCoordinates(coordinates?: string | null): [number, number] | null {
  if (!coordinates) return null;
  const s = coordinates.trim();
  let pair: [number, number] | null = null;
  const m = s.match(/^([-+]?\d+(?:\.\d+)?)\s*,\s*([-+]?\d+(?:\.\d+)?)$/);
  const decimalComma = s.match(/^([-+]?\d+),(\d+)\s*,\s*([-+]?\d+),(\d+)$/);
  if (m) pair = [parseFloat(m[1]), parseFloat(m[2])];
  else if (decimalComma) {
    pair = [
      parseFloat(`${decimalComma[1]}.${decimalComma[2]}`),
      parseFloat(`${decimalComma[3]}.${decimalComma[4]}`),
    ];
  } else if (/^https?:\/\//i.test(s)) pair = extractCoordinates(s);
  if (!pair) return null;
  const [lat, lng] = pair;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return [lat, lng];
}

// Link Maps di eBilling tanpa koordinat terbaca (link pendek): tetap ada
// titik lokasinya, hanya belum terverifikasi sampai tombol Check diklik.
function isMapsLink(coordinates?: string | null): boolean {
  if (!coordinates) return false;
  return /^https?:\/\/\S*(?:google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(coordinates.trim());
}

function locationUrlFromCoordinates(coordinates?: string | null): string | null {
  const coords = parseCustomerCoordinates(coordinates);
  if (coords) return `https://www.google.com/maps?q=${coords[0]},${coords[1]}`;
  // Link pendek: isi apa adanya supaya CS tinggal klik Check untuk
  // verifikasi; validateLocationUrl tetap menolak simpan sebelum itu.
  if (isMapsLink(coordinates)) return coordinates!.trim();
  return null;
}

// Wajib cek titik lokasi sebelum simpan/submit: kosong atau link tanpa
// koordinat yang bisa diekstrak (mis. link pendek) ditolak.
function validateLocationUrl(url?: string): string | null {
  if (!url || !url.trim()) {
    return 'Titik lokasi wajib diisi. Pilih pelanggan dari saran (bila ada titik lokasinya) atau tempel link Google Maps / shareloc.';
  }
  if (!extractCoordinates(url)) {
    return 'Titik lokasi belum terverifikasi: link tidak mengandung koordinat. Klik tombol Check (ikon pencarian) di samping field lokasi, lalu coba simpan lagi.';
  }
  return null;
}

function CustomerAutocomplete({ value, onChangeText, onSelect, required }: {
  value: string;
  onChangeText: (name: string) => void;
  onSelect: (customer: Customer) => void;
  required?: boolean;
}) {
  const [suggestions, setSuggestions] = useState<Customer[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);

  const handleChange = (text: string) => {
    onChangeText(text);
    if (timerRef.current) clearTimeout(timerRef.current);
    if (text.trim().length < 2) {
      setSuggestions([]);
      setOpen(false);
      return;
    }
    timerRef.current = setTimeout(async () => {
      const seq = ++seqRef.current;
      setLoading(true);
      try {
        const res = await api.get<{ status: string; data: Customer[] }>('/customers/search', {
          params: { q: text.trim(), limit: 10 },
        });
        if (seq !== seqRef.current) return;
        setSuggestions(res.data.data ?? []);
        setOpen(true);
      } catch {
        if (seq === seqRef.current) { setSuggestions([]); setOpen(false); }
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    }, 300);
  };

  return (
    <div className="relative">
      <Input
        required={required}
        className="uppercase"
        value={value}
        onChange={e => handleChange(e.target.value)}
        onFocus={() => { if (suggestions.length > 0) setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder="Ketik nama / telepon / ID pelanggan..."
        autoComplete="off"
      />
      {loading && <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-gray-400" />}
      {open && suggestions.length > 0 && (
        <div className="absolute z-50 mt-1 w-full max-h-72 overflow-y-auto bg-white rounded-xl border border-gray-200 shadow-xl">
          {suggestions.map(c => (
            <button
              key={c.id}
              type="button"
              className="w-full text-left px-3 py-2 hover:bg-blue-50 transition-colors border-b border-gray-50 last:border-0"
              onMouseDown={e => { e.preventDefault(); onSelect(c); setOpen(false); setSuggestions([]); }}
            >
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold text-sm text-gray-900">{c.name}</span>
                {c.billingTag && <Badge variant="info" className="text-[10px] px-1.5 py-0">{c.billingTag}</Badge>}
                <Badge variant={c.subscriptionStatus === 'On' ? 'success' : 'danger'} className="text-[10px] px-1.5 py-0">
                  {c.subscriptionStatus || '-'}
                </Badge>
              </div>
              <p className="text-[11px] text-gray-500 mt-0.5 truncate">
                {[c.customerCode, c.packageName, c.phone, c.address].filter(Boolean).join(' • ')}
              </p>
              {parseCustomerCoordinates(c.coordinates) ? (
                <p className="text-[11px] text-green-600 mt-0.5 flex items-center gap-1">
                  <MapPin className="w-3 h-3 shrink-0" />
                  Titik lokasi: {parseCustomerCoordinates(c.coordinates)?.join(', ')}
                </p>
              ) : isMapsLink(c.coordinates) ? (
                <p className="text-[11px] text-green-600 mt-0.5 flex items-center gap-1">
                  <MapPin className="w-3 h-3 shrink-0" />
                  Titik lokasi: link Maps (klik Check setelah dipilih)
                </p>
              ) : (
                <p className="text-[11px] text-amber-600 mt-0.5 flex items-center gap-1">
                  <MapPin className="w-3 h-3 shrink-0" />
                  Titik lokasi belum ada
                </p>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function BillingTagSelect({ value, onChange, tags }: {
  value: string;
  onChange: (tag: string) => void;
  tags: string[];
}) {
  const options = value && !tags.includes(value) ? [value, ...tags] : tags;
  return (
    <Select value={value} onChange={e => onChange(e.target.value)}>
      <option value="">— Tanpa tag —</option>
      {options.map(t => <option key={t} value={t}>{t}</option>)}
    </Select>
  );
}

function CustomerHistoryPanel({ customerId }: { customerId: number | string }) {
  const [history, setHistory] = useState<CustomerHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.get<{ status: string; data: CustomerHistory }>(`/customers/${customerId}/history`)
      .then(res => { if (!cancelled) setHistory(res.data.data); })
      .catch(() => { if (!cancelled) setError('Gagal memuat riwayat pelanggan.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [customerId]);

  if (loading) {
    return (
      <div className="p-4 bg-gray-50 rounded-xl border border-gray-100 flex items-center gap-2 text-sm text-gray-500">
        <Loader2 className="w-4 h-4 animate-spin" /> Memuat riwayat pelanggan...
      </div>
    );
  }
  if (error || !history) {
    return <div className="p-4 bg-gray-50 rounded-xl border border-gray-100 text-sm text-gray-500">{error || 'Riwayat tidak tersedia.'}</div>;
  }
  const c = history.customer;
  return (
    <div className="p-4 bg-blue-50/60 rounded-xl border border-blue-100 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <p className="text-xs text-blue-600 uppercase font-bold">Riwayat Pelanggan</p>
        {c.billingTag && <Badge variant="info" className="text-[10px] px-1.5 py-0">{c.billingTag}</Badge>}
        <Badge variant={c.subscriptionStatus === 'On' ? 'success' : 'danger'} className="text-[10px] px-1.5 py-0">
          {c.subscriptionStatus || '-'}
        </Badge>
        {c.packageName && <span className="text-xs text-gray-600">{c.packageName}</span>}
      </div>
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="bg-white rounded-lg p-2 border border-blue-100">
          <p className="text-lg font-bold text-gray-900">{history.totalTickets}</p>
          <p className="text-[10px] text-gray-500 uppercase font-bold">Total Tiket</p>
        </div>
        <div className="bg-white rounded-lg p-2 border border-blue-100">
          <p className="text-lg font-bold text-gray-900">{history.byType.maintenance}</p>
          <p className="text-[10px] text-gray-500 uppercase font-bold">Perbaikan</p>
        </div>
        <div className="bg-white rounded-lg p-2 border border-blue-100">
          <p className="text-lg font-bold text-gray-900">{history.last90Days}</p>
          <p className="text-[10px] text-gray-500 uppercase font-bold">90 Hari</p>
        </div>
      </div>
      <p className="text-xs text-gray-600">
        Aktif: {history.activeTickets} • 30 hari terakhir: {history.last30Days}
        {history.lastTicketAt && <> • Terakhir: {format(parseISO(history.lastTicketAt), 'd MMM yyyy')}</>}
      </p>
      {history.recentTickets.length > 0 && (
        <div className="space-y-1">
          {history.recentTickets.slice(0, 5).map(t => (
            <div key={t.id} className="flex items-center justify-between gap-2 text-xs bg-white rounded-lg px-2 py-1.5 border border-blue-100">
              <span className="truncate text-gray-700">
                #{t.externalId ?? t.id} • {t.type === 'maintenance' ? (t.issue || 'Maintenance') : t.type}
              </span>
              <span className="shrink-0 text-gray-500">{format(parseISO(t.createdAt), 'd MMM yyyy')} • {t.status}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ProblematicCustomersView() {
  const [days, setDays] = useState<30 | 90 | 365>(90);
  const [tag, setTag] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [rows, setRows] = useState<ProblematicCustomer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<ProblematicCustomer | null>(null);

  useEffect(() => {
    api.get<{ status: string; data: Array<{ tag: string; isActive: boolean }> }>('/billing-sources/tags')
      .then(res => setTags((res.data.data ?? []).map(t => t.tag)))
      .catch(() => setTags([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api.get<{ status: string; data: { customers: ProblematicCustomer[] } }>('/customers/problematic', {
      params: { days, ...(tag ? { tag } : {}), min: 2, limit: 50 },
    })
      .then(res => { if (!cancelled) setRows(res.data.data?.customers ?? []); })
      .catch(() => { if (!cancelled) { setRows([]); setError('Gagal memuat laporan. Coba refresh halaman.'); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [days, tag]);

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-lg font-bold text-gray-900">Pelanggan Sering Bermasalah</h3>
        <p className="text-sm text-gray-500">
          Peringkat pelanggan dengan request terbanyak. Klik baris untuk lihat riwayat tiketnya.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {([30, 90, 365] as const).map(d => (
          <button
            key={d}
            onClick={() => setDays(d)}
            className={cn(
              'px-4 py-2 rounded-lg text-sm font-medium transition-colors',
              days === d ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
            )}
          >
            {d === 365 ? '1 tahun' : `${d} hari`}
          </button>
        ))}
        <Select className="w-auto" value={tag} onChange={e => setTag(e.target.value)}>
          <option value="">Semua tag</option>
          {tags.map(t => <option key={t} value={t}>{t}</option>)}
        </Select>
        {loading && <Loader2 className="w-4 h-4 animate-spin text-gray-400" />}
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 uppercase tracking-wider border-b border-gray-100">
                <th className="px-4 py-3 font-semibold">#</th>
                <th className="px-4 py-3 font-semibold">Pelanggan</th>
                <th className="px-4 py-3 font-semibold">Paket</th>
                <th className="px-4 py-3 font-semibold text-center">Request</th>
                <th className="px-4 py-3 font-semibold text-center">Aktif</th>
                <th className="px-4 py-3 font-semibold">Terakhir</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr
                  key={r.id}
                  onClick={() => setSelected(r)}
                  className="border-b border-gray-50 last:border-0 hover:bg-blue-50/60 cursor-pointer transition-colors"
                >
                  <td className="px-4 py-3 text-gray-400 font-semibold">{i + 1}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-gray-900">{r.name}</span>
                      {r.billingTag && <Badge variant="info" className="text-[10px] px-1.5 py-0">{r.billingTag}</Badge>}
                      <Badge variant={r.subscriptionStatus === 'On' ? 'success' : 'danger'} className="text-[10px] px-1.5 py-0">
                        {r.subscriptionStatus || '-'}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-gray-500 mt-0.5 truncate max-w-xs">
                      {[r.customerCode, r.phone, r.address].filter(Boolean).join(' • ')}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-gray-600">{r.packageName || '-'}</td>
                  <td className="px-4 py-3 text-center">
                    <span className={cn('font-bold', r.ticketCount >= 4 ? 'text-red-600' : r.ticketCount >= 3 ? 'text-orange-600' : 'text-gray-900')}>
                      {r.ticketCount}x
                    </span>
                    <p className="text-[10px] text-gray-400">
                      {r.byType.maintenance} perbaikan
                      {r.byType.installation > 0 && ` • ${r.byType.installation} pasang`}
                      {r.byType.dismantle > 0 && ` • ${r.byType.dismantle} cabut`}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-center">
                    {r.activeCount > 0
                      ? <Badge variant="warning">{r.activeCount}</Badge>
                      : <span className="text-gray-400">-</span>}
                  </td>
                  <td className="px-4 py-3 text-gray-600">
                    {r.lastTicketAt ? format(parseISO(r.lastTicketAt), 'd MMM yyyy') : '-'}
                    {r.lastIssue && <p className="text-[11px] text-gray-500 truncate max-w-[180px]">{r.lastIssue}</p>}
                  </td>
                </tr>
              ))}
              {!loading && rows.length === 0 && !error && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-gray-500">
                    Tidak ada pelanggan dengan 2 request atau lebih dalam {days === 365 ? '1 tahun' : `${days} hari`} terakhir{tag ? ` untuk tag ${tag}` : ''}. Bagus, lagi adem.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <p className="text-xs text-gray-400">
        Hanya menghitung tiket yang terhubung ke data pelanggan eBilling. Pelanggan dengan 1 request tidak ditampilkan.
      </p>

      <AnimatePresence>
        {selected && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
            onClick={() => setSelected(null)}
          >
            <motion.div
              initial={{ scale: 0.97, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.97, opacity: 0 }}
              className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[85vh] overflow-y-auto p-5 space-y-3"
              onClick={e => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h4 className="font-bold text-gray-900">{selected.name}</h4>
                  <p className="text-xs text-gray-500">
                    {[selected.customerCode, selected.phone, selected.address].filter(Boolean).join(' • ')}
                  </p>
                </div>
                <button onClick={() => setSelected(null)} className="p-1.5 text-gray-400 hover:bg-gray-100 rounded-lg">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <CustomerHistoryPanel customerId={selected.id} />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function LocationWritebackView() {
  const [tag, setTag] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [rows, setRows] = useState<LocationCandidate[]>([]);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get<{ status: string; data: { total: number; candidates: LocationCandidate[] } }>(
        '/customers/location-candidates',
        { params: tag ? { tag } : {} }
      );
      setRows(res.data.data?.candidates ?? []);
      setChecked(new Set());
    } catch (err: any) {
      setRows([]);
      setError(err?.response?.data?.message || 'Gagal memuat kandidat. Coba refresh halaman.');
    } finally {
      setLoading(false);
    }
  }, [tag]);

  useEffect(() => {
    api.get<{ status: string; data: Array<{ tag: string; isActive: boolean }> }>('/billing-sources/tags')
      .then(res => setTags((res.data.data ?? []).map(t => t.tag)))
      .catch(() => setTags([]));
  }, []);

  useEffect(() => { load(); }, [load]);

  const toggle = (id: number) => setChecked(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const allChecked = rows.length > 0 && rows.every(r => checked.has(r.id));
  const toggleAll = () => setChecked(allChecked ? new Set() : new Set(rows.slice(0, 50).map(r => r.id)));

  const sync = async () => {
    const ids = [...checked];
    if (ids.length === 0) return;
    if (!confirm(`Tulis titik lokasi ${ids.length} pelanggan ke eBilling pakai titik tiket terbaru? Yang koordinat billingnya kosong atau jaraknya lebih dari 1 km akan diganti, yang sudah dekat tidak ditimpa.`)) return;
    setSyncing(true);
    setResult('');
    setError('');
    try {
      const res = await api.post<{ status: string; data: { okCount: number; errorCount: number; skippedCount: number; results: Array<{ name?: string; status: string; message?: string }> } }>(
        '/customers/location-writeback',
        { customerIds: ids }
      );
      const d = res.data.data;
      const failed = (d.results ?? []).filter(r => r.status !== 'ok')
        .map(r => `${r.name || '-'}: ${r.message || r.status}`).join('; ');
      setResult(`Selesai: ${d.okCount} berhasil ditulis ke billing${d.skippedCount ? `, ${d.skippedCount} dilewati` : ''}${d.errorCount ? `, ${d.errorCount} gagal` : ''}.${failed ? ` Detail: ${failed}` : ''}`);
      await load();
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Sync balik gagal. Coba lagi.');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-lg font-bold text-gray-900">Sync Lokasi ke Billing</h3>
        <p className="text-sm text-gray-500">
          Pelanggan yang koordinat billingnya kosong, atau jaraknya lebih dari 1 km dari titik tiket terbaru.
          Pilih lalu sync — ditulis pakai titik tiket terbaru, yang jaraknya masih dekat tidak disentuh.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select className="w-auto" value={tag} onChange={e => setTag(e.target.value)}>
          <option value="">Semua tag</option>
          {tags.map(t => <option key={t} value={t}>{t}</option>)}
        </Select>
        <span className="text-sm text-gray-500">{rows.length} kandidat</span>
        {loading && <Loader2 className="w-4 h-4 animate-spin text-gray-400" />}
        <button
          onClick={sync}
          disabled={syncing || checked.size === 0}
          className="ml-auto px-4 py-2 rounded-lg text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
        >
          {syncing && <Loader2 className="w-4 h-4 animate-spin" />}
          Sync ke Billing ({checked.size})
        </button>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {result && <p className="text-sm text-green-700 bg-green-50 border border-green-100 rounded-lg px-3 py-2">{result}</p>}

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 uppercase tracking-wider border-b border-gray-100">
                <th className="px-4 py-3">
                  <input type="checkbox" checked={allChecked} onChange={toggleAll} disabled={rows.length === 0} />
                </th>
                <th className="px-4 py-3 font-semibold">Pelanggan</th>
                <th className="px-4 py-3 font-semibold">Alasan</th>
                <th className="px-4 py-3 font-semibold">Titik Billing → Tiket Terbaru</th>
                <th className="px-4 py-3 font-semibold text-center">Tiket</th>
                <th className="px-4 py-3 font-semibold">Terakhir</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id} className="border-b border-gray-50 last:border-0 hover:bg-blue-50/60 transition-colors">
                  <td className="px-4 py-3">
                    <input type="checkbox" checked={checked.has(r.id)} onChange={() => toggle(r.id)} />
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-gray-900">{r.name}</span>
                      {r.billingTag && <Badge variant="info" className="text-[10px] px-1.5 py-0">{r.billingTag}</Badge>}
                      <Badge variant={r.subscriptionStatus === 'On' ? 'success' : 'danger'} className="text-[10px] px-1.5 py-0">
                        {r.subscriptionStatus || '-'}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-gray-500 mt-0.5 truncate max-w-xs">
                      {[r.customerCode, r.phone, r.address].filter(Boolean).join(' • ')}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    {r.reason === 'empty'
                      ? <Badge variant="warning" className="text-[10px] px-1.5 py-0">Kosong</Badge>
                      : <Badge variant="danger" className="text-[10px] px-1.5 py-0">
                          Jarak {r.distanceMeters != null ? (r.distanceMeters >= 1000 ? `${(r.distanceMeters / 1000).toFixed(1)} km` : `${r.distanceMeters} m`) : 'jauh'}
                        </Badge>}
                  </td>
                  <td className="px-4 py-3">
                    {r.currentPoint && (
                      <a
                        href={`https://www.google.com/maps?q=${r.currentPoint}`}
                        target="_blank" rel="noopener noreferrer"
                        className="text-gray-400 hover:underline block text-xs line-through"
                      >
                        {r.currentPoint}
                      </a>
                    )}
                    <a
                      href={`https://www.google.com/maps?q=${r.location}`}
                      target="_blank" rel="noopener noreferrer"
                      className="text-blue-600 hover:underline inline-flex items-center gap-1"
                    >
                      <MapPin className="w-3.5 h-3.5" />{r.location}
                    </a>
                  </td>
                  <td className="px-4 py-3 text-center text-gray-600">
                    {r.pointCount} titik / {r.ticketCount} tiket
                  </td>
                  <td className="px-4 py-3 text-gray-600">
                    {r.lastTicketAt ? format(parseISO(r.lastTicketAt), 'd MMM yyyy') : '-'}
                  </td>
                </tr>
              ))}
              {!loading && rows.length === 0 && !error && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-gray-500">
                    Tidak ada kandidat{tag ? ` untuk tag ${tag}` : ''}. Semua pelanggan yang punya titik tiket koordinat billingnya sudah dekat.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <p className="text-xs text-gray-400">
        Maksimal 50 pelanggan per batch. Titik yang ditulis adalah titik tiket terbaru; periksa jaraknya sebelum sync.
        Setiap penulisan tercatat di audit log.
      </p>
    </div>
  );
}

function BillingSettingsSection() {
  const [sources, setSources] = useState<BillingSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [editing, setEditing] = useState<BillingSource | null>(null);
  const [form, setForm] = useState({ tag: '', account: '', username: '', password: '' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<{ status: string; data: BillingSource[] }>('/billing-sources');
      setSources(res.data.data ?? []);
    } catch (err: any) {
      setMsg({ type: 'error', text: err?.response?.data?.message || 'Gagal memuat daftar billing.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const resetForm = () => {
    setEditing(null);
    setForm({ tag: '', account: '', username: '', password: '' });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      if (editing) {
        const payload: any = { tag: form.tag, account: form.account, username: form.username };
        if (form.password) payload.password = form.password;
        await api.patch(`/billing-sources/${editing.id}`, payload);
        setMsg({ type: 'success', text: `Billing ${form.tag.toUpperCase()} diperbarui.` });
      } else {
        await api.post('/billing-sources', form);
        setMsg({ type: 'success', text: `Billing ${form.tag.toUpperCase()} ditambahkan. Klik Sinkron untuk mengambil data pelanggan.` });
      }
      resetForm();
      await load();
    } catch (err: any) {
      setMsg({ type: 'error', text: err?.response?.data?.message || 'Gagal menyimpan billing.' });
    } finally {
      setSaving(false);
    }
  };

  const runAction = async (source: BillingSource, action: 'test' | 'sync') => {
    setBusyId(source.id);
    setMsg(null);
    try {
      const res = await api.post(`/billing-sources/${source.id}/${action}`, action === 'sync' ? { force: true } : {});
      const d = res.data?.data ?? {};
      setMsg({
        type: 'success',
        text: action === 'test'
          ? `Login ${source.tag} berhasil. Total pelanggan: ${d.total}.`
          : `Sinkron ${source.tag}: ${d.message || d.status || 'selesai'}`,
      });
      await load();
    } catch (err: any) {
      setMsg({ type: 'error', text: err?.response?.data?.message || `Gagal ${action === 'test' ? 'uji login' : 'sinkron'} ${source.tag}.` });
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const toggleActive = async (source: BillingSource) => {
    setBusyId(source.id);
    try {
      await api.patch(`/billing-sources/${source.id}`, { isActive: !source.isActive });
      await load();
    } catch (err: any) {
      setMsg({ type: 'error', text: err?.response?.data?.message || 'Gagal mengubah status billing.' });
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (source: BillingSource) => {
    if (!confirm(`Hapus billing ${source.tag}?`)) return;
    setBusyId(source.id);
    try {
      await api.delete(`/billing-sources/${source.id}`);
      setMsg({ type: 'success', text: `Billing ${source.tag} dihapus.` });
      await load();
    } catch (err: any) {
      setMsg({ type: 'error', text: err?.response?.data?.message || 'Gagal menghapus billing.' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card>
      <div className="p-6 border-b border-gray-100">
        <h2 className="text-lg font-bold text-gray-900">Billing (eBilling)</h2>
        <p className="text-sm text-gray-500 mt-1">
          Sumber data pelanggan untuk autocomplete tiket. Sinkron otomatis dicek harian;
          export hanya bila total pelanggan berubah.
        </p>
      </div>
      <div className="p-6 space-y-6">
        {msg && (
          <div className={cn('p-3 rounded-xl text-sm border', msg.type === 'success'
            ? 'bg-green-50 text-green-700 border-green-100'
            : 'bg-red-50 text-red-700 border-red-100')}>
            {msg.text}
          </div>
        )}

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-gray-500">
            <Loader2 className="w-4 h-4 animate-spin" /> Memuat billing...
          </div>
        ) : sources.length === 0 ? (
          <p className="text-sm text-gray-500">Belum ada billing terdaftar. Tambahkan lewat form di bawah.</p>
        ) : (
          <div className="space-y-3">
            {sources.map(source => (
              <div key={source.id} className="p-4 rounded-xl border border-gray-200 space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge variant="info">{source.tag}</Badge>
                  <Badge variant={source.isActive ? 'success' : 'danger'}>
                    {source.isActive ? 'Aktif' : 'Nonaktif'}
                  </Badge>
                  {source.lastSyncStatus && (
                    <Badge variant={source.lastSyncStatus === 'ok' ? 'success' : source.lastSyncStatus === 'error' ? 'danger' : 'warning'}>
                      {source.lastSyncStatus}
                    </Badge>
                  )}
                  <span className="text-sm text-gray-600">
                    Account {source.account} • User {source.username}
                  </span>
                </div>
                <p className="text-xs text-gray-500">
                  Pelanggan tersinkron: {source.customerCount ?? '-'}
                  {source.lastSyncedAt && <> • Sinkron terakhir: {format(parseISO(source.lastSyncedAt), 'd MMM yyyy HH:mm')}</>}
                  {source.lastCheckedAt && <> • Cek terakhir: {format(parseISO(source.lastCheckedAt), 'd MMM yyyy HH:mm')}</>}
                </p>
                {source.lastSyncMessage && <p className="text-xs text-gray-500">{source.lastSyncMessage}</p>}
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button type="button" variant="outline" className="h-8 text-xs" disabled={busyId === source.id}
                    onClick={() => runAction(source, 'test')}>
                    {busyId === source.id ? <Loader2 className="w-3 h-3 animate-spin" /> : null} Uji Login
                  </Button>
                  <Button type="button" className="h-8 text-xs" disabled={busyId === source.id}
                    onClick={() => runAction(source, 'sync')}>
                    {busyId === source.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />} Sinkron Sekarang
                  </Button>
                  <Button type="button" variant="outline" className="h-8 text-xs" disabled={busyId === source.id}
                    onClick={() => { setEditing(source); setForm({ tag: source.tag, account: source.account, username: source.username, password: '' }); }}>
                    Edit
                  </Button>
                  <Button type="button" variant="outline" className="h-8 text-xs" disabled={busyId === source.id}
                    onClick={() => toggleActive(source)}>
                    {source.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                  </Button>
                  <Button type="button" variant="danger" className="h-8 text-xs" disabled={busyId === source.id}
                    onClick={() => remove(source)}>
                    Hapus
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={handleSave} className="space-y-4 border-t border-gray-100 pt-6">
          <h3 className="font-bold text-gray-900">{editing ? `Edit Billing ${editing.tag}` : 'Tambah Billing'}</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Tag</label>
              <Input required value={form.tag} onChange={e => setForm({ ...form, tag: e.target.value })} placeholder="GEKA / GECONNECT" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Account</label>
              <Input required value={form.account} onChange={e => setForm({ ...form, account: e.target.value })} placeholder="Account eBilling" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Username</label>
              <Input required value={form.username} onChange={e => setForm({ ...form, username: e.target.value })} placeholder="Username admin eBilling" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Password{editing ? ' (kosongkan bila tidak berubah)' : ''}
              </label>
              <Input type="password" required={!editing} value={form.password}
                onChange={e => setForm({ ...form, password: e.target.value })}
                placeholder={editing ? '••••••••' : 'Password admin eBilling'} autoComplete="new-password" />
            </div>
          </div>
          <div className="flex gap-3">
            <Button type="submit" disabled={saving}>
              {saving ? <><Loader2 className="w-4 h-4 animate-spin" /> Menyimpan...</> : editing ? 'Simpan Perubahan' : 'Tambah Billing'}
            </Button>
            {editing && (
              <Button type="button" variant="outline" onClick={resetForm}>Batal Edit</Button>
            )}
          </div>
        </form>
      </div>
    </Card>
  );
}

// --- Main App ---

/**
 * AppShell wraps the real app logic and consumes the AuthContext.
 * The outer `App` export simply wraps everything in <AuthProvider>.
 */
function AppShell() {
  const { user: authUser, login, logout, isLoading: authLoading } = useAuth();

  // Map AuthUser → legacy User shape so existing sub-views keep working
  const user: User | null = authUser
    ? {
        id:       authUser.userId,
        username: authUser.username,
        role:     authUser.role as UserRole,
        name:     authUser.name,
        phone:    authUser.phone ?? undefined,
      }
    : null;

  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [currentTime, setCurrentTime] = useState(new Date());

  // Real-time clock
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Auth State
  const [loginForm, setLoginForm] = useState({ username: '', password: '' });
  const [loginError, setLoginError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Fetch app data whenever the authenticated user changes
  useEffect(() => {
    if (user) {
      fetchData();
    } else {
      setTickets([]);
      setUsers([]);
      setSettings(null);
    }
    // Check for ticketId in URL
    const params = new URLSearchParams(window.location.search);
    if (params.has('ticketId')) {
      setActiveTab('tickets');
    }
  }, [authUser]);

  const fetchData = async () => {
    if (!user) return;
    setLoading(true);
    try {
      // Tickets — the v1 route filters by role server-side via JWT
      const [ticketsRes] = await Promise.all([
        api.get<{ status: string; data: Ticket[] }>('/tickets'),
      ]);
      const rawTickets = (ticketsRes.data.data ?? ticketsRes.data as unknown as Ticket[]) as any[];
      // SQL drivers return numeric ids; the UI throughout expects strings.
      setTickets(rawTickets.map((t) => ({
        ...t,
        id: String(t.id),
        displayId: t.displayId ?? t.externalId,
        assignedTechnicianIds: (t.assignedTechnicianIds ?? []).map((v: any) => String(v)),
      })) as Ticket[]);

      const normalizeUsers = (list: any[]): User[] =>
        list.map((u) => ({ ...u, id: String(u.id) })) as User[];

      if (user.role === 'superuser' || user.role === 'admin' || user.role === 'supervisor') {
        const [usersRes, settingsRes] = await Promise.all([
          api.get<{ status: string; data: User[] }>('/users'),
          api.get<{ status: string; data: AppSettings }>('/settings'),
        ]);
        const rawUsers = (usersRes.data.data ?? usersRes.data as unknown as User[]) as any[];
        setUsers(normalizeUsers(rawUsers));
        const smap = (settingsRes.data.data as any)?.map ?? {};
        setSettings({
          whatsappGroup: smap.whatsapp_group ?? '',
          templateInstallation: smap.template_installation ?? '',
          templateMaintenance: smap.template_maintenance ?? '',
          templateDismantle: smap.template_dismantle ?? '',
          templateClosed: smap.template_closed ?? '',
          mediaRetentionDays: Number(smap.media_retention_days ?? 60),
        });
      } else {
        // Technicians / vendors only need the worker list for name resolution
        const techRes = await api.get<{ status: string; data: User[] }>('/users/technicians');
        const rawTechs = (techRes.data.data ?? techRes.data as unknown as User[]) as any[];
        setUsers(normalizeUsers(rawTechs));
        setSettings(null);
      }
    } catch (err) {
      console.error('Fetch error:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    const result = await login(loginForm);
    if (!result.success) {
      setLoginError(result.message ?? 'Username atau password salah');
    }
  };

  const handleLogout = () => {
    logout();
  };

  if (!user) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-md"
        >
          <Card className="p-8">
            <div className="flex flex-col items-center mb-8">
              <div className="w-16 h-16 bg-white rounded-2xl flex items-center justify-center mb-4 overflow-hidden">
                <img
                  src="https://geka.net.id/img/logo.png"
                  alt="GekaNet Logo"
                  className="w-16 h-16 object-contain"
                />
              </div>
              <h1 className="text-2xl font-bold text-gray-900">GEKANET Ticketing</h1>
              <p className="text-gray-500">Silakan masuk ke akun Anda</p>
            </div>

            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Username</label>
                <Input
                  value={loginForm.username}
                  onChange={e => setLoginForm({ ...loginForm, username: e.target.value })}
                  placeholder="Masukkan username"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Password</label>
                <div className="relative">
                  <Input
                    type={showPassword ? "text" : "password"}
                    value={loginForm.password}
                    onChange={e => setLoginForm({ ...loginForm, password: e.target.value })}
                    placeholder="Masukkan password"
                    required
                    className="pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              {loginError && <p className="text-red-500 text-sm">{loginError}</p>}
              <Button type="submit" className="w-full py-3 mt-2">Masuk</Button>
            </form>

            <div className="mt-6 pt-6 border-t border-gray-100">
              <p className="text-xs text-center text-gray-400">
                &copy; GEKANET 2026 dev by <a href="https://wa.me/6281227647500" target="_blank" rel="noopener noreferrer" className="hover:text-blue-600 transition-colors">azis</a> | <a href="https://wa.me/6285156174374" target="_blank" rel="noopener noreferrer" className="hover:text-blue-600 transition-colors">sidiq</a>
              </p>
            </div>
          </Card>
        </motion.div>
      </div>
    );
  }

  const navItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: ['admin', 'technician', 'vendor', 'supervisor', 'superuser'] },
    { id: 'tickets', label: 'Tiket Open', icon: TicketIcon, roles: ['admin', 'technician', 'vendor', 'supervisor', 'superuser'] },
    { id: 'tickets_closed', label: 'Tiket Closed', icon: CheckCircle2, roles: ['admin', 'supervisor', 'superuser'] },
    { id: 'export', label: 'Export', icon: Download, roles: ['admin', 'supervisor', 'superuser'] },
    { id: 'reports', label: 'Laporan', icon: CheckCircle2, roles: ['admin', 'supervisor', 'superuser'] },
    { id: 'problematic', label: 'Pelanggan Bermasalah', icon: AlertCircle, roles: ['admin', 'technician', 'supervisor', 'superuser'] },
    { id: 'location_writeback', label: 'Sync Lokasi ke Billing', icon: MapPin, roles: ['admin', 'superuser'] },
    { id: 'users', label: 'User', icon: Users, roles: ['superuser'] },
    { id: 'logs', label: 'Log Aktivitas', icon: RefreshCw, roles: ['superuser'] },
    { id: 'settings', label: 'Pengaturan', icon: Settings, roles: ['superuser'] },
  ];

  const filteredNav = navItems.filter(item => item.roles.includes(user.role));

  return (
    <div className="min-h-screen bg-gray-50 flex">
      {/* Sidebar Mobile Overlay */}
      <AnimatePresence>
        {isSidebarOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setIsSidebarOpen(false)}
            className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          />
        )}
      </AnimatePresence>

      {/* Sidebar */}
      <aside className={cn(
        "fixed inset-y-0 left-0 w-64 bg-white border-r border-gray-200 z-50 transition-transform lg:translate-x-0 lg:static",
        isSidebarOpen ? "translate-x-0" : "-translate-x-full"
      )}>
        <div className="h-full flex flex-col">
          <div className="p-6 flex items-center gap-3 border-bottom border-gray-100">
            <div className="w-16 h-16 bg-white rounded-2xl flex items-center justify-center mb-4 overflow-hidden">
              <img
                src="https://geka.net.id/img/logo.png"
                alt="GekaNet Logo"
                className="w-16 h-16 object-contain"
              />
            </div>
            <span className="font-bold text-xl text-gray-900 tracking-tight">GekaNet</span>
          </div>

          <nav className="flex-1 p-4 space-y-1">
            {filteredNav.map(item => (
              <button
                key={item.id}
                onClick={() => {
                  setActiveTab(item.id);
                  setIsSidebarOpen(false);
                }}
                className={cn(
                  "w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-200 text-left whitespace-nowrap",
                  activeTab === item.id
                    ? "bg-blue-50 text-blue-600 font-semibold"
                    : "text-gray-500 hover:bg-gray-50 hover:text-gray-900"
                )}
              >
                <item.icon className="w-5 h-5 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="p-4 border-t border-gray-100">
            <div className="flex items-center gap-3 px-4 py-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center text-blue-700 font-bold">
                {user.name.charAt(0)}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-gray-900 truncate">{user.name}</p>
                <p className="text-xs text-gray-500 capitalize">{user.role}</p>
              </div>
            </div>
            <button
              onClick={handleLogout}
              className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-red-600 hover:bg-red-50 transition-colors"
            >
              <LogOut className="w-5 h-5" />
              Keluar
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-gray-200 flex items-center justify-between px-4 lg:px-8 sticky top-0 z-30">
          <button
            onClick={() => setIsSidebarOpen(true)}
            className="lg:hidden p-2 text-gray-500 hover:bg-gray-100 rounded-lg"
          >
            <Menu className="w-6 h-6" />
          </button>
          <h2 className="text-lg font-bold text-gray-900 capitalize">
            {navItems.find(i => i.id === activeTab)?.label}
          </h2>
          <div className="flex items-center gap-4">
            <div className="hidden sm:flex flex-col items-end">
              <span className="text-sm font-medium text-gray-900">{format(currentTime, 'EEEE, d MMMM yyyy')}</span>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-gray-500 tabular-nums">
                  {format(currentTime, 'HH:mm:ss')}
                </span>
                <span className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">WIB</span>
              </div>
            </div>
          </div>
        </header>

        <div className="flex-1 p-4 lg:p-8 overflow-y-auto">
          <AnimatePresence mode="wait">
            {activeTab === 'dashboard' && (
              <motion.div key="dashboard" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <DashboardView tickets={tickets} user={user} users={users} />
              </motion.div>
            )}
            {activeTab === 'tickets' && (
              <motion.div key="tickets" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <TicketsView tickets={tickets} user={user} users={users} onRefresh={fetchData} showClosed={false} />
              </motion.div>
            )}
            {activeTab === 'tickets_closed' && (
              <motion.div key="tickets_closed" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <TicketsView tickets={tickets} user={user} users={users} onRefresh={fetchData} showClosed={true} />
              </motion.div>
            )}
            {activeTab === 'export' && (
              <motion.div key="export" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <ExportView tickets={tickets} users={users} />
              </motion.div>
            )}
            {activeTab === 'reports' && (
              <motion.div key="reports" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <ReportsView tickets={tickets} users={users} />
              </motion.div>
            )}
            {activeTab === 'problematic' && (
              <motion.div key="problematic" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <ProblematicCustomersView />
              </motion.div>
            )}
            {activeTab === 'location_writeback' && (
              <motion.div key="location_writeback" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <LocationWritebackView />
              </motion.div>
            )}
            {activeTab === 'users' && (
              <motion.div key="users" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <UsersView users={users} onRefresh={fetchData} />
              </motion.div>
            )}
            {activeTab === 'logs' && (
              <motion.div key="logs" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <LogsView />
              </motion.div>
            )}
            {activeTab === 'settings' && (
              <motion.div key="settings" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <SettingsView settings={settings} onRefresh={fetchData} onSettingsSaved={setSettings} user={user} />
              </motion.div>
            )}
          </AnimatePresence>

          <div className="mt-8 pt-6 border-t border-gray-100">
            <p className="text-xs text-center text-gray-400">
              @GEKANET 2026 . dev <a href="https://wa.me/6281227647500" target="_blank" rel="noopener noreferrer" className="hover:text-blue-600 transition-colors">azis</a> | <a href="https://wa.me/6285156174374" target="_blank" rel="noopener noreferrer" className="hover:text-blue-600 transition-colors">sidiq</a>
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}

// --- Helpers ---

const extractCoordinates = (url?: string): [number, number] | null => {
  if (!url) return null;

  // Try to match lat,lng in various Google Maps URL formats
  // Prioritize more specific location markers over map center (@)

  // 1. !3d and !4d (common in place URLs, very specific)
  const d3Match = url.match(/!3d([-+]?\d+\.\d+)/);
  const d4Match = url.match(/!4d([-+]?\d+\.\d+)/);
  if (d3Match && d4Match) return [parseFloat(d3Match[1]), parseFloat(d4Match[1])];

  // 2. query=lat,lng
  const queryMatch = url.match(/query=([-+]?\d+\.\d+),([-+]?\d+\.\d+)/);
  if (queryMatch) return [parseFloat(queryMatch[1]), parseFloat(queryMatch[2])];

  // 3. ll=lat,lng
  const llMatch = url.match(/ll=([-+]?\d+\.\d+),([-+]?\d+\.\d+)/);
  if (llMatch) return [parseFloat(llMatch[1]), parseFloat(llMatch[2])];

  // 4. q=lat,lng
  const qMatch = url.match(/q=([-+]?\d+\.\d+),([-+]?\d+\.\d+)/);
  if (qMatch) return [parseFloat(qMatch[1]), parseFloat(qMatch[2])];

  // 5. /maps/place/lat,lng
  const placeMatch = url.match(/\/maps\/place\/([-+]?\d+\.\d+),([-+]?\d+\.\d+)/);
  if (placeMatch) return [parseFloat(placeMatch[1]), parseFloat(placeMatch[2])];

  // 6. /maps/search/lat,lng
  const searchMatch = url.match(/\/maps\/search\/([-+]?\d+\.\d+),([-+]?\d+\.\d+)/);
  if (searchMatch) return [parseFloat(searchMatch[1]), parseFloat(searchMatch[2])];

  // 7. /maps/dir/lat,lng
  const dirMatch = url.match(/\/maps\/dir\/([-+]?\d+\.\d+),([-+]?\d+\.\d+)/);
  if (dirMatch) return [parseFloat(dirMatch[1]), parseFloat(dirMatch[2])];

  // 8. @lat,lng (often just the map center, use as fallback)
  const atMatch = url.match(/@([-+]?\d+\.\d+),([-+]?\d+\.\d+)/);
  if (atMatch) return [parseFloat(atMatch[1]), parseFloat(atMatch[2])];

  // 9. Just lat,lng in the string (e.g. "-7.123, 110.123")
  const rawMatch = url.match(/([-+]?\d+\.\d+)\s*,\s*([-+]?\d+\.\d+)/);
  if (rawMatch) return [parseFloat(rawMatch[1]), parseFloat(rawMatch[2])];

  return null;
};

// --- Sub-Views ---

function DashboardView({ tickets, user, users }: { tickets: Ticket[]; user: User; users: User[] }) {
  const isAssignedToUser = (t: Ticket) => t.technicianId === user.id || t.assignedTechnicianIds?.includes(user.id);
  const isUserOpenTicket = (t: Ticket) => t.status === 'open' && (isAssignedToUser(t) || !t.assignedTechnicianIds || t.assignedTechnicianIds.length === 0);

  const stats = (user.role === 'technician' || user.role === 'vendor')
    ? {
      total: tickets.filter(t => isAssignedToUser(t) || (t.status === 'open' && (!t.assignedTechnicianIds || t.assignedTechnicianIds.length === 0))).length,
      open: tickets.filter(t => isUserOpenTicket(t)).length,
      inProgress: tickets.filter(t => isAssignedToUser(t) && t.status === 'in-progress').length,
      completed: tickets.filter(t => isAssignedToUser(t) && t.status === 'completed').length,
      maintenance: tickets.filter(t => (isAssignedToUser(t) || (t.status === 'open' && (!t.assignedTechnicianIds || t.assignedTechnicianIds.length === 0))) && t.type === 'maintenance').length,
      installation: tickets.filter(t => (isAssignedToUser(t) || (t.status === 'open' && (!t.assignedTechnicianIds || t.assignedTechnicianIds.length === 0))) && t.type === 'installation').length,
      dismantle: tickets.filter(t => (isAssignedToUser(t) || (t.status === 'open' && (!t.assignedTechnicianIds || t.assignedTechnicianIds.length === 0))) && t.type === 'dismantle').length,
    }
    : {
      total: tickets.length,
      open: tickets.filter(t => t.status === 'open').length,
      inProgress: tickets.filter(t => t.status === 'in-progress').length,
      completed: tickets.filter(t => t.status === 'completed').length,
      maintenance: tickets.filter(t => t.type === 'maintenance').length,
      installation: tickets.filter(t => t.type === 'installation').length,
      dismantle: tickets.filter(t => t.type === 'dismantle').length,
    };

  const userTickets = (user.role === 'technician' || user.role === 'vendor')
    ? tickets.filter(t => (t.technicianId === user.id || t.assignedTechnicianIds?.includes(user.id)) && t.status !== 'completed')
    : tickets.filter(t => t.status !== 'completed');

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-6"
    >
      {(user.role === 'technician' || user.role === 'vendor') && (
        <div className="p-4 bg-blue-600 rounded-2xl text-white shadow-lg shadow-blue-200">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-white/20 backdrop-blur-md flex items-center justify-center">
              <UserIcon className="w-6 h-6" />
            </div>
            <div>
              <p className="text-blue-100 text-sm font-medium">Selamat Bekerja,</p>
              <h2 className="text-xl font-bold">{user.name}</h2>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="Total Tiket"
          value={stats.total}
          icon={TicketIcon}
          color="blue"
          detail={renderTicketTypeDetail(stats.installation, stats.maintenance, stats.dismantle)}
        />
        <StatCard
          title="Tiket Terbuka"
          value={stats.open}
          icon={AlertCircle}
          color="yellow"
          detail={renderTicketTypeDetail(
            tickets.filter(t => t.status === 'open' && ((user.role === 'technician' || user.role === 'vendor') ? (isAssignedToUser(t) || !t.assignedTechnicianIds || t.assignedTechnicianIds.length === 0) : true) && t.type === 'installation').length,
            tickets.filter(t => t.status === 'open' && ((user.role === 'technician' || user.role === 'vendor') ? (isAssignedToUser(t) || !t.assignedTechnicianIds || t.assignedTechnicianIds.length === 0) : true) && t.type === 'maintenance').length,
            tickets.filter(t => t.status === 'open' && ((user.role === 'technician' || user.role === 'vendor') ? (isAssignedToUser(t) || !t.assignedTechnicianIds || t.assignedTechnicianIds.length === 0) : true) && t.type === 'dismantle').length
          )}
        />
        <StatCard
          title="Dalam Proses"
          value={stats.inProgress}
          icon={Clock}
          color="orange"
          detail={renderTicketTypeDetail(
            tickets.filter(t => ((user.role === 'technician' || user.role === 'vendor') ? isAssignedToUser(t) : true) && t.status === 'in-progress' && t.type === 'installation').length,
            tickets.filter(t => ((user.role === 'technician' || user.role === 'vendor') ? isAssignedToUser(t) : true) && t.status === 'in-progress' && t.type === 'maintenance').length,
            tickets.filter(t => ((user.role === 'technician' || user.role === 'vendor') ? isAssignedToUser(t) : true) && t.status === 'in-progress' && t.type === 'dismantle').length
          )}
        />
        <StatCard
          title="Selesai"
          value={stats.completed}
          icon={CheckCircle2}
          color="green"
          detail={renderTicketTypeDetail(
            tickets.filter(t => ((user.role === 'technician' || user.role === 'vendor') ? isAssignedToUser(t) : true) && t.status === 'completed' && t.type === 'installation').length,
            tickets.filter(t => ((user.role === 'technician' || user.role === 'vendor') ? isAssignedToUser(t) : true) && t.status === 'completed' && t.type === 'maintenance').length,
            tickets.filter(t => ((user.role === 'technician' || user.role === 'vendor') ? isAssignedToUser(t) : true) && t.status === 'completed' && t.type === 'dismantle').length
          )}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2 p-6">
          <h3 className="text-lg font-bold text-gray-900 mb-4">Tiket Terbaru</h3>
          <div className="space-y-4">
            {userTickets.slice(0, 5).map(ticket => (
              <div key={ticket.id} className="flex items-center justify-between p-4 rounded-xl border border-gray-100 hover:bg-gray-50 transition-colors">
                <div className="flex items-center gap-4">
                  <div className={cn(
                    "w-10 h-10 rounded-lg flex items-center justify-center",
                    ticket.type === 'installation' ? "bg-blue-100 text-blue-600" : ticket.type === 'dismantle' ? "bg-red-100 text-red-600" : "bg-orange-100 text-orange-600"
                  )}>
                    {ticket.type === 'installation' ? <Plus className="w-5 h-5" /> : ticket.type === 'dismantle' ? <Trash2 className="w-5 h-5" /> : <Settings className="w-5 h-5" />}
                  </div>
                  <div>
                    <p className="font-bold text-gray-900">{ticket.customerName}</p>
                    <p className="text-xs text-gray-500">{ticket.address}</p>
                  </div>
                </div>
                <Badge variant={ticket.status === 'completed' ? 'success' : ticket.status === 'open' ? 'danger' : 'warning'}>
                  {ticket.status}
                </Badge>
              </div>
            ))}
            {userTickets.length === 0 && <p className="text-center text-gray-500 py-8">Belum ada tiket</p>}
          </div>
        </Card>

        <Card className="p-6">
          <h3 className="text-lg font-bold text-gray-900 mb-4">Distribusi Pekerjaan</h3>
          <div className="space-y-6">
            <ProgressItem label="Pemasangan Baru" value={stats.installation} total={stats.total} color="bg-blue-500" />
            <ProgressItem label="Maintenance" value={stats.maintenance} total={stats.total} color="bg-orange-500" />
            <ProgressItem label="Dismantle" value={stats.dismantle} total={stats.total} color="bg-red-500" />
          </div>
        </Card>
      </div>
    </motion.div>
  );
}

function StatCard({ title, value, icon: Icon, color, detail }: { title: string; value: number; icon: any; color: 'blue' | 'yellow' | 'orange' | 'green'; detail?: React.ReactNode }) {
  const colors = {
    blue: 'bg-blue-50 text-blue-600',
    yellow: 'bg-yellow-50 text-yellow-600',
    orange: 'bg-orange-50 text-orange-600',
    green: 'bg-green-50 text-green-600',
  };
  return (
    <Card className="p-6">
      <div className="flex items-center gap-4">
        <div className={cn("w-12 h-12 rounded-2xl flex items-center justify-center", colors[color])}>
          <Icon className="w-6 h-6" />
        </div>
        <div>
          <p className="text-sm font-medium text-gray-500">{title}</p>
          <p className="text-2xl font-bold text-gray-900">{value}</p>
        </div>
      </div>
      {detail}
    </Card>
  );
}

function ProgressItem({ label, value, total, color }: { label: string; value: number; total: number; color: string }) {
  const percentage = total > 0 ? (value / total) * 100 : 0;
  return (
    <div className="space-y-2">
      <div className="flex justify-between text-sm">
        <span className="font-medium text-gray-700">{label}</span>
        <span className="text-gray-500">{value} ({Math.round(percentage)}%)</span>
      </div>
      <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
        <div className={cn("h-full rounded-full transition-all duration-500", color)} style={{ width: `${percentage}%` }} />
      </div>
    </div>
  );
}

const renderTicketTypeDetail = (installation: number, maintenance: number, dismantle?: number) => (
  <div className="mt-3 flex flex-wrap gap-2">
    <span className="inline-flex items-center rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700">
      Pemasangan Baru: {installation}
    </span>
    <span className="inline-flex items-center rounded-full bg-orange-50 px-2.5 py-1 text-xs font-medium text-orange-700">
      Maintenance: {maintenance}
    </span>
    {dismantle !== undefined && (
      <span className="inline-flex items-center rounded-full bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700">
        Dismantle: {dismantle}
      </span>
    )}
  </div>
);

const preventImplicitFormSubmit = (e: React.KeyboardEvent<HTMLFormElement>) => {
  if (e.key !== 'Enter' || e.shiftKey) return;

  const target = e.target as HTMLElement | null;
  const tagName = target?.tagName?.toLowerCase();

  if (tagName === 'textarea' || tagName === 'button') return;

  e.preventDefault();
};

function TicketsView({ tickets, user, users, onRefresh, showClosed = false }: { tickets: Ticket[]; user: User; users: User[]; onRefresh: () => void; showClosed?: boolean }) {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [isEditTicketModalOpen, setIsEditTicketModalOpen] = useState(false);
  const [isTechPickerOpen, setIsTechPickerOpen] = useState(false);
  const [filterType, setFilterType] = useState<'all' | TicketType>(showClosed ? 'installation' : 'maintenance');
  const [billingFilter, setBillingFilter] = useState<'all' | 'entered' | 'not_entered'>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [billingTags, setBillingTags] = useState<string[]>([]);

  useEffect(() => {
    api.get<{ status: string; data: Array<{ tag: string; isActive: boolean }> }>('/billing-sources/tags')
      .then(res => setBillingTags((res.data.data ?? []).map(t => t.tag)))
      .catch(() => setBillingTags([]));
  }, []);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'map'>('list');
  const [mapMode, setMapMode] = useState<'street' | 'satellite' | 'hybrid'>('hybrid');
  const [isMapModeDropdownOpen, setIsMapModeDropdownOpen] = useState(false);
  const [isResolving, setIsResolving] = useState(false);
  const [locationErrors, setLocationErrors] = useState({ newTicket: '', editTicket: '', report: '' });
  const [ticketModalMode, setTicketModalMode] = useState<'action' | 'edit'>('action');
  const [isCreatingTicket, setIsCreatingTicket] = useState(false);
  const [isUpdatingTicket, setIsUpdatingTicket] = useState(false);
  const [isEditingTicket, setIsEditingTicket] = useState(false);
  const [isResendingNotif, setIsResendingNotif] = useState(false);
  const [isUploadingFile, setIsUploadingFile] = useState(false);

  // Refs for synchronous spam prevention
  const isCreatingTicketRef = useRef(false);
  const isUpdatingTicketRef = useRef(false);
  const isEditingTicketRef = useRef(false);

  const [newTicket, setNewTicket] = useState({
    type: 'installation' as TicketType,
    customerName: '',
    customerId: null as number | null,
    billingTag: '',
    address: '',
    locationUrl: '',
    phone: '',
    issue: '',
    package: '',
    notes: '',
    attachmentUrl: '',
    attachmentName: '',
    assignedTechnicianIds: [] as string[],
  });

  const [report, setReport] = useState({
    status: 'completed' as TicketStatus,
    report: '',
    technicianNotes: '',
    assignedTechnicianIds: [] as string[],
    reportAttachmentUrl: '',
    reportAttachmentName: '',
    customerName: '',
    customerId: null as number | null,
    billingTag: '',
    phone: '',
    address: '',
    locationUrl: '',
    package: '',
    issue: '',
    notes: '',
    type: 'installation' as TicketType,
    billingEntered: false,
  });

  const [editTicket, setEditTicket] = useState({
    type: 'installation' as TicketType,
    status: 'open' as TicketStatus,
    customerName: '',
    customerId: null as number | null,
    billingTag: '',
    address: '',
    locationUrl: '',
    phone: '',
    issue: '',
    package: '',
    notes: '',
    assignedTechnicianIds: [] as string[],
    attachmentUrl: '',
    attachmentName: '',
  });

  const isFieldWorker = user.role === 'technician' || user.role === 'vendor';
  const isVendor = user.role === 'vendor';
  const canEditTicket = user.role === 'admin' || user.role === 'superuser';
  const technicians = users.filter(u => u.role === 'technician' || !u.role);
  const workerUsers = users.filter(u => u.role === 'technician' || u.role === 'vendor' || !u.role);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ticketId = params.get('ticketId');
    if (ticketId && tickets.length > 0) {
      // Search by displayId / externalId first (human-readable), then fall back to internal id
      const ticket = tickets.find(t => String(t.displayId) === ticketId)
        || tickets.find(t => String((t as any).externalId) === ticketId)
        || tickets.find(t => t.id === ticketId);
      if (ticket) {
        setSelectedTicket(ticket);
        // Clear the URL param so it doesn't reopen on refresh if the user closes it
        window.history.replaceState({}, '', window.location.pathname);
      }
    }
  }, [tickets]);

  const filteredTickets = tickets
    .filter(t => showClosed ? t.status === 'completed' : t.status !== 'completed')
    .filter(t => {
      if ((user.role === 'technician' || user.role === 'vendor')) {
        const isMainTechnician = t.technicianId === user.id;
        const isAssignedTechnician = t.assignedTechnicianIds?.includes(user.id);

        // If ticket has assigned technicians, only show to those technicians
        if (t.assignedTechnicianIds && t.assignedTechnicianIds.length > 0) {
          return isAssignedTechnician;
        }

        // Open tickets without assigned technicians are visible to all
        if (t.status === 'open') return true;
        if (t.status === 'in-progress') return isMainTechnician || isAssignedTechnician;

        return false;
      }
      return true;
    })
    .filter(t => filterType === 'all' ? true : t.type === filterType)
    .filter(t => {
      if (!showClosed || t.type !== 'installation' || billingFilter === 'all') return true;
      return billingFilter === 'entered' ? !!t.billingEntered : !t.billingEntered;
    })
    .filter(t => tagFilter === 'all' ? true : (t.billingTag || '') === tagFilter)
    .filter(t =>
      t.customerName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      t.address.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (t.issue && t.issue.toLowerCase().includes(searchQuery.toLowerCase()))
    );

  const openTicketModal = (mode: 'action' | 'edit') => {
    if (!selectedTicket) return;
    setTicketModalMode(mode);
    setReport({
      status: selectedTicket.status === 'open' && mode === 'action' ? 'completed' : selectedTicket.status,
      report: selectedTicket.report || '',
      technicianNotes: selectedTicket.technicianNotes || '',
      assignedTechnicianIds: isVendor
        ? [user.id]
        : (selectedTicket.assignedTechnicianIds && selectedTicket.assignedTechnicianIds.length > 0
            ? selectedTicket.assignedTechnicianIds
            : (user.role === 'technician' ? [user.id] : [])),
      reportAttachmentUrl: selectedTicket.reportAttachmentUrl || '',
      reportAttachmentName: selectedTicket.reportAttachmentName || '',
      customerName: selectedTicket.customerName || '',
      customerId: selectedTicket.customerId ? Number(selectedTicket.customerId) : null,
      billingTag: selectedTicket.billingTag || '',
      phone: selectedTicket.phone || '',
      address: selectedTicket.address || '',
      locationUrl: selectedTicket.locationUrl || '',
      package: selectedTicket.package || '',
      issue: selectedTicket.issue || '',
      notes: selectedTicket.notes || '',
      type: selectedTicket.type,
      billingEntered: !!selectedTicket.billingEntered,
    });
    setIsReportModalOpen(true);
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();

    const locationError = validateLocationUrl(newTicket.locationUrl);
    if (locationError) {
      setLocationErrors(prev => ({ ...prev, newTicket: locationError }));
      document.getElementById('new-ticket-location')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setLocationErrors(prev => ({ ...prev, newTicket: '' }));
    
    // Check ref synchronously to prevent race conditions
    if (isCreatingTicketRef.current) return;
    
    // Set ref immediately (synchronous)
    isCreatingTicketRef.current = true;
    setIsCreatingTicket(true);
    
    try {
      // Duplicate check
      const isDuplicate = tickets.some(t =>
        t.status !== 'completed' && (
          (newTicket.customerId && t.customerId && Number(t.customerId) === newTicket.customerId) ||
          (!newTicket.customerId && t.customerName.toLowerCase() === newTicket.customerName.toLowerCase())
        )
      );

      if (isDuplicate) {
        if (!confirm(`Pelanggan dengan nama "${newTicket.customerName}" sudah memiliki tiket yang masih aktif. Apakah Anda yakin ingin membuat tiket baru?`)) {
          return;
        }
      }

      await api.post('/tickets', {
        ...newTicket,
        customerName: newTicket.customerName.trim().toUpperCase(),
        address: newTicket.address.trim().toUpperCase(),
        issue: newTicket.issue.trim().toUpperCase(),
      });
      setIsModalOpen(false);
      onRefresh();
      setNewTicket({
        type: 'installation',
        customerName: '',
        customerId: null,
        billingTag: '',
        address: '',
        locationUrl: '',
        phone: '',
        issue: '',
        package: '',
        notes: '',
        attachmentUrl: '',
        attachmentName: '',
        assignedTechnicianIds: [],
      });
    } catch (err) {
      console.error(err);
    } finally {
      isCreatingTicketRef.current = false;
      setIsCreatingTicket(false);
    }
  };

  const handleUpdateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    
    // Check ref synchronously to prevent race conditions
    if (!selectedTicket || isUpdatingTicketRef.current) return;

    // Edit data tiket menyimpan locationUrl: titik lokasi wajib terverifikasi.
    // Mode aksi/laporan tidak mengubah lokasi, jadi tidak diblokir di sini.
    if (ticketModalMode === 'edit') {
      const locationError = validateLocationUrl(report.locationUrl);
      if (locationError) {
        setLocationErrors(prev => ({ ...prev, report: locationError }));
        document.getElementById('report-location')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      setLocationErrors(prev => ({ ...prev, report: '' }));
    }

    // Rule: a ticket may only be closed when an executor (technician) is assigned.
    if (ticketModalMode === 'action' && report.status === 'completed' && report.assignedTechnicianIds.length === 0) {
      alert('Tidak dapat menutup tiket: pilih minimal satu teknisi sebagai eksekutor.');
      return;
    }
    
    // Set ref immediately (synchronous)
    isUpdatingTicketRef.current = true;
    setIsUpdatingTicket(true);
    try {
      await api.patch(`/tickets/${selectedTicket.id}`, ticketModalMode === 'edit' ? {
        customerName: report.customerName.trim().toUpperCase(),
        customerId: report.customerId,
        billingTag: report.billingTag || null,
        phone: report.phone,
        address: report.address.trim().toUpperCase(),
        locationUrl: report.locationUrl,
        package: report.package,
        issue: report.issue.trim().toUpperCase(),
        notes: report.notes,
        type: report.type,
        billingEntered: report.billingEntered,
        assignedTechnicianIds: report.assignedTechnicianIds,
      } : {
        status: report.status,
        report: report.report,
        technicianNotes: report.technicianNotes,
        assignedTechnicianIds: report.assignedTechnicianIds,
        reportAttachmentUrl: report.reportAttachmentUrl,
        reportAttachmentName: report.reportAttachmentName,
        billingEntered: canEditTicket ? report.billingEntered : selectedTicket.billingEntered,
        completedAt: report.status === 'completed' ? (selectedTicket.completedAt || new Date().toISOString()) : undefined
      });
      setIsReportModalOpen(false);
      setSelectedTicket(null);
      setReport({
        status: 'completed',
        report: '',
        technicianNotes: '',
        assignedTechnicianIds: [],
        reportAttachmentUrl: '',
        reportAttachmentName: '',
        customerName: '',
        customerId: null,
        billingTag: '',
        phone: '',
        address: '',
        locationUrl: '',
        package: '',
        issue: '',
        notes: '',
        type: 'installation',
        billingEntered: false,
      });
      onRefresh();
    } catch (err) {
      console.error(err);
    } finally {
      isUpdatingTicketRef.current = false;
      setIsUpdatingTicket(false);
    }
  };

  const handleEditTicketSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const locationError = validateLocationUrl(editTicket.locationUrl);
    if (locationError) {
      setLocationErrors(prev => ({ ...prev, editTicket: locationError }));
      document.getElementById('edit-ticket-location')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setLocationErrors(prev => ({ ...prev, editTicket: '' }));
    
    // Check ref synchronously to prevent race conditions
    if (!selectedTicket || isEditingTicketRef.current) return;

    // Set ref immediately (synchronous)
    isEditingTicketRef.current = true;
    setIsEditingTicket(true);
    try {
      const patchRes = await api.patch(`/tickets/${selectedTicket.id}`, {
        ...editTicket,
        customerName: editTicket.customerName.trim().toUpperCase(),
        address: editTicket.address.trim().toUpperCase(),
        issue: editTicket.issue.trim().toUpperCase(),
        completedAt: editTicket.status === 'completed'
          ? (selectedTicket.completedAt || new Date().toISOString())
          : undefined
      });
      setSelectedTicket(patchRes.data?.data ?? patchRes.data);
      setIsEditTicketModalOpen(false);
      onRefresh();
    } catch (err) {
      console.error(err);
    } finally {
      isEditingTicketRef.current = false;
      setIsEditingTicket(false);
    }
  };

  const handleDeleteTicket = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (!confirm('Apakah Anda yakin ingin menghapus tiket ini?')) return;
    try {
      await api.delete(`/tickets/${id}`);
      onRefresh();
    } catch (err) {
      console.error(err);
    }
  };


  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <Input
              className="pl-10"
              placeholder="Cari pelanggan, alamat, atau kendala..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
          </div>
          <Select
            className="w-auto"
            value={filterType}
            onChange={e => setFilterType(e.target.value as any)}
          >
            <option value="all">Semua Tipe</option>
            <option value="installation">Pemasangan</option>
            <option value="maintenance">Maintenance</option>
            <option value="dismantle">Dismantle</option>
          </Select>

          {billingTags.length > 0 && (
            <Select
              className="w-auto"
              value={tagFilter}
              onChange={e => setTagFilter(e.target.value)}
            >
              <option value="all">Semua Tag</option>
              {billingTags.map(t => <option key={t} value={t}>{t}</option>)}
            </Select>
          )}

          {showClosed && filterType === 'installation' && (
            <Select
              className="w-auto"
              value={billingFilter}
              onChange={e => setBillingFilter(e.target.value as any)}
            >
              <option value="all">Semua Billing</option>
              <option value="entered">Sudah Entry Billing</option>
              <option value="not_entered">Belum Entry Billing</option>
            </Select>
          )}

          <div className="flex items-center bg-white rounded-lg border border-gray-300 p-1">
            <button
              onClick={() => setViewMode('list')}
              className={cn(
                "p-1.5 rounded-md transition-all",
                viewMode === 'list' ? "bg-blue-50 text-blue-600" : "text-gray-400 hover:text-gray-600"
              )}
              title="List View"
            >
              <List className="w-4 h-4" />
            </button>
            <button
              onClick={() => setViewMode('map')}
              className={cn(
                "p-1.5 rounded-md transition-all",
                viewMode === 'map' ? "bg-blue-50 text-blue-600" : "text-gray-400 hover:text-gray-600"
              )}
              title="Map View"
            >
              <MapIcon className="w-4 h-4" />
            </button>
          </div>
        </div>
        {(user.role === 'admin' || user.role === 'superuser') && !showClosed && (
          <Button onClick={() => setIsModalOpen(true)}>
            <Plus className="w-4 h-4" />
            Buat Tiket Baru
          </Button>
        )}
      </div>

      {viewMode === 'list' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredTickets.map(ticket => (
            <div key={ticket.id}>
              <Card className="hover:border-blue-300 transition-all cursor-pointer group" onClick={() => setSelectedTicket(ticket)}>
                {(user.role === 'technician' || user.role === 'vendor') ? (
                  <div className="p-3 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-full bg-blue-50 flex items-center justify-center text-blue-600">
                        <UserIcon className="w-4 h-4" />
                      </div>
                      <div>
                        <h4 className="font-bold text-sm text-gray-900 group-hover:text-blue-600 transition-colors leading-tight">{ticket.customerName}</h4>
                        <p className="text-[10px] text-gray-500 flex items-center gap-1 mt-0.5">
                          <MapPin className="w-2.5 h-2.5" />
                          {ticket.address}
                        </p>
                        <p className="text-[10px] font-medium text-blue-600 mt-0.5 line-clamp-1">
                          {ticket.type === 'installation' ? `Paket: ${ticket.package}` : ticket.type === 'dismantle' ? `Alasan: ${ticket.issue}` : `Kendala: ${ticket.issue}`}
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-gray-300 group-hover:text-blue-500 transition-all group-hover:translate-x-1" />
                  </div>
                ) : (
                  <div className="p-4 space-y-3">
                    <div className="flex justify-between items-start">
                      <Badge variant={ticket.type === 'installation' ? 'info' : ticket.type === 'dismantle' ? 'danger' : 'warning'} className="text-[10px] px-1.5 py-0">
                        {ticket.type === 'installation' ? 'Pemasangan' : ticket.type === 'dismantle' ? 'Dismantle' : 'Maintenance'}
                      </Badge>
                      <Badge variant={ticket.status === 'completed' ? 'success' : ticket.status === 'open' ? 'danger' : 'warning'} className="text-[10px] px-1.5 py-0">
                        {ticket.status}
                      </Badge>
                      {showClosed && ticket.type === 'installation' && (
                        <Badge variant={ticket.billingEntered ? 'success' : 'warning'} className="text-[10px] px-1.5 py-0">
                          {ticket.billingEntered ? 'Billing OK' : 'Belum Billing'}
                        </Badge>
                      )}
                      {ticket.billingTag && (
                        <Badge variant="info" className="text-[10px] px-1.5 py-0">{ticket.billingTag}</Badge>
                      )}
                    </div>

                    <div>
                      <h4 className="font-bold text-gray-900 group-hover:text-blue-600 transition-colors leading-tight">{ticket.customerName}</h4>
                      <p className="text-[11px] text-gray-500 mt-0.5 flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {format(parseISO(ticket.createdAt), 'd MMM yyyy, HH:mm')}
                      </p>
                    </div>

                    <div className="space-y-1.5 text-xs text-gray-600">
                      <div className="flex items-start gap-2">
                        <MapPin className="w-3.5 h-3.5 text-gray-400 shrink-0 mt-0.5" />
                        <span className="line-clamp-1">{ticket.address}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <UserIcon className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                        <span className="truncate">{
                          ticket.assignedTechnicianIds && ticket.assignedTechnicianIds.length > 0
                            ? ticket.assignedTechnicianIds.map(id => workerUsers.find(u => u.id === id)?.name || 'Unknown').join(', ')
                            : (technicians.find(t => t.id === ticket.technicianId)?.name || 'Unassigned')
                        }</span>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-gray-50 flex justify-between items-center">
                      <div className="flex items-center gap-3">
                        <span className="text-[10px] font-mono text-gray-400">#{String(ticket.id).slice(-6)}</span>
                        {!showClosed && (
                          <button
                            onClick={(e) => handleDeleteTicket(e, ticket.id)}
                            className="p-1 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-md transition-all opacity-0 group-hover:opacity-100"
                            title="Hapus Tiket"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <ChevronRight className="w-4 h-4 text-gray-300 group-hover:text-blue-500 transition-all group-hover:translate-x-1" />
                    </div>
                  </div>
                )}
              </Card>
            </div>
          ))}
          {filteredTickets.length === 0 && (
            <div className="col-span-full py-12 text-center text-gray-500">
              {showClosed ? 'Tidak ada tiket yang sudah selesai' : 'Tidak ada tiket yang ditemukan'}
            </div>
          )}
        </div>
      ) : (
        <Card className="h-[600px] relative z-0 overflow-hidden">
          <div className="absolute top-4 right-4 z-[1000]">
            <div className="relative">
              <button
                onClick={() => setIsMapModeDropdownOpen(!isMapModeDropdownOpen)}
                className="flex items-center gap-2 px-3 py-2 bg-white/80 backdrop-blur-md border border-gray-200 rounded-lg shadow-lg hover:bg-white transition-all text-sm font-medium text-gray-700"
              >
                <Layers className="w-4 h-4 text-blue-600" />
                <span className="capitalize">{mapMode}</span>
              </button>

              <AnimatePresence>
                {isMapModeDropdownOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 10, scale: 0.95 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 10, scale: 0.95 }}
                    className="absolute right-0 mt-2 w-32 bg-white rounded-lg shadow-xl border border-gray-100 p-1 overflow-hidden"
                  >
                    {(['street', 'satellite', 'hybrid'] as const).map((mode) => (
                      <button
                        key={mode}
                        onClick={() => {
                          setMapMode(mode);
                          setIsMapModeDropdownOpen(false);
                        }}
                        className={cn(
                          "w-full text-left px-3 py-2 text-xs font-medium rounded-md transition-all capitalize",
                          mapMode === mode
                            ? "bg-blue-50 text-blue-600"
                            : "text-gray-600 hover:bg-gray-50"
                        )}
                      >
                        {mode}
                      </button>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
          <MapContainer
            center={[-7.5, 110.5]}
            zoom={8}
            style={{ height: '100%', width: '100%' }}
          >
            {mapMode === 'street' ? (
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
            ) : mapMode === 'satellite' ? (
              <TileLayer
                attribution='&copy; <a href="https://www.esri.com/">Esri</a>, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community'
                url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
              />
            ) : (
              <>
                <TileLayer
                  attribution='&copy; <a href="https://www.esri.com/">Esri</a>, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community'
                  url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                />
                <TileLayer
                  attribution='&copy; <a href="https://www.esri.com/">Esri</a>, HERE, Garmin, FAO, NOAA, USGS, EPA, NPS'
                  url="https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"
                />
              </>
            )}
            {filteredTickets.map(ticket => {
              const coords = extractCoordinates(ticket.locationUrl);
              if (!coords) return null;

              return (
                <Marker
                  key={ticket.id}
                  position={coords}
                  icon={L.icon({
                    iconUrl: ticket.type === 'dismantle'
                      ? 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-red.png'
                      : ticket.type === 'installation'
                        ? 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-blue.png'
                        : 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-orange.png',
                    shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/0.7.7/images/marker-shadow.png',
                    iconSize: [25, 41],
                    iconAnchor: [12, 41],
                    popupAnchor: [1, -34],
                    shadowSize: [41, 41]
                  })}
                >
                  <Popup>
                    <div className="p-1 min-w-[200px]">
                      <div className="flex justify-between items-start mb-2">
                        <Badge variant={ticket.type === 'installation' ? 'info' : ticket.type === 'dismantle' ? 'danger' : 'warning'}>
                          {ticket.type === 'installation' ? 'Pemasangan' : ticket.type === 'dismantle' ? 'Dismantle' : 'Maintenance'}
                        </Badge>
                        <Badge variant={ticket.status === 'completed' ? 'success' : ticket.status === 'open' ? 'danger' : 'warning'}>
                          {ticket.status}
                        </Badge>
                      </div>
                      <h4 className="font-bold text-gray-900 mb-1">{ticket.customerName}</h4>
                      <p className="text-xs text-gray-500 mb-2 flex items-center gap-1">
                        <MapPin className="w-3 h-3" />
                        {ticket.address}
                      </p>
                      <div className="space-y-1 text-xs text-gray-600 mb-3">
                        <div className="flex items-center gap-2">
                          <UserIcon className="w-3 h-3 text-gray-400" />
                          <span>{
                            ticket.assignedTechnicianIds && ticket.assignedTechnicianIds.length > 0
                              ? ticket.assignedTechnicianIds.map(id => workerUsers.find(u => u.id === id)?.name || 'Unknown').join(', ')
                              : (technicians.find(t => t.id === ticket.technicianId)?.name || 'Unassigned')
                          }</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <AlertCircle className="w-3 h-3 text-gray-400" />
                          <span className="font-medium text-blue-600">{ticket.type === 'installation' ? ticket.package : ticket.issue}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Clock className="w-3 h-3 text-gray-400" />
                          <span>{format(parseISO(ticket.createdAt), 'd MMM yyyy')}</span>
                        </div>
                      </div>
                      <Button
                        variant="outline"
                        className="w-full py-1 text-xs"
                        onClick={() => setSelectedTicket(ticket)}
                      >
                        Lihat Detail
                      </Button>
                    </div>
                  </Popup>
                </Marker>
              );
            })}
          </MapContainer>
        </Card>
      )}

      {/* Detail Modal */}
      <AnimatePresence>
        {selectedTicket && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSelectedTicket(null)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-lg bg-white rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
                <h3 className="text-xl font-bold text-gray-900">Detail Tiket</h3>
                <button onClick={() => setSelectedTicket(null)} className="p-2 hover:bg-gray-200 rounded-full transition-colors">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-6 space-y-6 max-h-[70vh] overflow-y-auto">
                <div className="grid grid-cols-2 gap-4">
                  <div className="p-3 bg-gray-50 rounded-xl">
                    <p className="text-xs text-gray-500 uppercase font-bold mb-1">Status</p>
                    <Badge variant={selectedTicket.status === 'completed' ? 'success' : 'warning'}>{selectedTicket.status}</Badge>
                  </div>
                  <div className="p-3 bg-gray-50 rounded-xl">
                    <p className="text-xs text-gray-500 uppercase font-bold mb-1">Tipe</p>
                    <Badge variant={selectedTicket.type === 'installation' ? 'info' : selectedTicket.type === 'dismantle' ? 'danger' : 'warning'}>{selectedTicket.type === 'installation' ? 'Pemasangan' : selectedTicket.type === 'dismantle' ? 'Dismantle' : 'Maintenance'}</Badge>
                  </div>
                </div>

                <div className="space-y-4">
                  <DetailItem icon={UserIcon} label="Pelanggan" value={selectedTicket.customerName} />
                  <DetailItem icon={Phone} label="Telepon" value={selectedTicket.phone} />
                  <DetailItem icon={MapPin} label="Alamat" value={selectedTicket.address} />
                  {selectedTicket.billingTag && (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-gray-500 uppercase font-bold">Tag Billing</span>
                      <Badge variant="info">{selectedTicket.billingTag}</Badge>
                    </div>
                  )}
                  {selectedTicket.customerId && (
                    <CustomerHistoryPanel customerId={selectedTicket.customerId} />
                  )}
                  {selectedTicket.locationUrl && (
                    <div className="flex items-start gap-3 p-3 bg-blue-50 rounded-xl border border-blue-100 group/loc">
                      <div className="w-8 h-8 rounded-lg bg-blue-100 flex items-center justify-center text-blue-600 shrink-0">
                        <MapPin className="w-4 h-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-blue-600 uppercase font-bold mb-0.5">Lokasi</p>
                        <div className="flex flex-col gap-1">
                          <a
                            href={selectedTicket.locationUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-sm text-blue-700 hover:underline break-all flex items-center gap-1"
                          >
                            Lihat Lokasi di Peta
                            <ChevronRight className="w-3 h-3" />
                          </a>
                          {!extractCoordinates(selectedTicket.locationUrl) && (
                            <div className="mt-2 p-3 bg-amber-50 rounded-xl border border-amber-100">
                              <div className="flex items-center gap-2 text-amber-700 mb-2">
                                <AlertCircle className="w-3.5 h-3.5" />
                                <p className="text-[10px] font-bold uppercase tracking-wider">Koordinat Tidak Terdeteksi</p>
                              </div>
                              <p className="text-[10px] text-amber-600 mb-3 leading-relaxed">
                                Link ini mungkin link pendek (goo.gl) atau format tidak standar. Gunakan tool di bawah untuk menerjemahkannya.
                              </p>
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="w-full h-8 text-[10px] font-bold bg-white border-amber-200 text-amber-700 hover:bg-amber-100 hover:border-amber-300 transition-all"
                                disabled={isResolving}
                                onClick={async (e) => {
                                  e.preventDefault();
                                  setIsResolving(true);
                                  try {
                                    const res = await api.post(`/tickets/${selectedTicket.id}/resolve-location`);
                                    const updatedTicket = res.data?.data ?? res.data;
                                    if (updatedTicket) {
                                      setSelectedTicket({
                                        ...updatedTicket,
                                        id: String(updatedTicket.id),
                                        displayId: updatedTicket.displayId ?? updatedTicket.externalId,
                                      });
                                      onRefresh();
                                    } else {
                                      alert('Gagal memperbarui link lokasi');
                                    }
                                  } catch (err) {
                                    console.error(err);
                                    alert('Gagal memperbarui link lokasi');
                                  } finally {
                                    setIsResolving(false);
                                  }
                                }}
                              >
                                {isResolving ? (
                                  <Loader2 className="w-3 h-3 animate-spin mr-2" />
                                ) : (
                                  <RefreshCw className="w-3 h-3 mr-2" />
                                )}
                                Terjemahkan Link (Resolve)
                              </Button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="space-y-1">
                    <p className="text-xs text-gray-500 uppercase font-bold flex items-center gap-2">
                      <UserIcon className="w-3 h-3" />
                      Teknisi yang Mengerjakan
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {selectedTicket.assignedTechnicianIds && selectedTicket.assignedTechnicianIds.length > 0 ? (
                        selectedTicket.assignedTechnicianIds.map(id => (
                          <span key={id} className="px-2 py-0.5 rounded-full text-xs font-semibold uppercase tracking-wider bg-blue-100 text-blue-700">
                            {technicians.find(t => t.id === id)?.name || 'Unknown'}
                          </span>
                        ))
                      ) : (
                        <span className="text-sm text-gray-400 italic">Belum ada teknisi yang ditugaskan</span>
                      )}
                    </div>
                  </div>

                  {selectedTicket.notes && (
                    <DetailItem icon={FileText} label="Catatan Lapor" value={selectedTicket.notes} />
                  )}

                  {selectedTicket.technicianNotes && (
                    <DetailItem icon={FileText} label="Catatan Teknisi" value={selectedTicket.technicianNotes} />
                  )}

                  {selectedTicket.attachmentUrl && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between p-3 bg-gray-50 rounded-xl border border-gray-100">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-gray-200 flex items-center justify-center text-gray-600 shrink-0">
                            <Paperclip className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs text-gray-500 uppercase font-bold mb-0.5">Lampiran</p>
                            <p className="text-sm text-gray-700 truncate">{selectedTicket.attachmentName}</p>
                          </div>
                        </div>
                        <a
                          href={selectedTicket.attachmentUrl}
                          download={selectedTicket.attachmentName}
                          className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                        >
                          <Download className="w-4 h-4" />
                        </a>
                      </div>
                      <MediaPlayer url={selectedTicket.attachmentUrl} name={selectedTicket.attachmentName} />
                    </div>
                  )}

                  {selectedTicket.type === 'installation' ? (
                    <DetailItem icon={Plus} label="Paket" value={selectedTicket.package || '-'} />
                  ) : selectedTicket.type === 'dismantle' ? (
                    <DetailItem icon={Trash2} label="Alasan Pelepasan" value={selectedTicket.issue || '-'} />
                  ) : (
                    <DetailItem icon={AlertCircle} label="Kendala" value={selectedTicket.issue || '-'} />
                  )}

                  {selectedTicket.report && (
                    <div className="p-4 bg-blue-50 rounded-xl border border-blue-100">
                      <p className="text-xs text-blue-600 uppercase font-bold mb-2">Laporan Pekerjaan</p>
                      <p className="text-sm text-gray-700 whitespace-pre-wrap mb-3">{selectedTicket.report}</p>

                      {selectedTicket.reportAttachmentUrl && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between p-2 bg-white rounded-lg border border-blue-100">
                            <div className="flex items-center gap-2 min-w-0">
                              <Paperclip className="w-3 h-3 text-blue-500 shrink-0" />
                              <p className="text-xs text-gray-600 truncate">{selectedTicket.reportAttachmentName}</p>
                            </div>
                            <a
                              href={selectedTicket.reportAttachmentUrl}
                              download={selectedTicket.reportAttachmentName}
                              className="p-1 text-blue-600 hover:bg-blue-50 rounded transition-colors"
                            >
                              <Download className="w-3 h-3" />
                            </a>
                          </div>
                          <MediaPlayer url={selectedTicket.reportAttachmentUrl} name={selectedTicket.reportAttachmentName} />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div className="p-6 border-t border-gray-100 bg-gray-50/50 flex gap-3">
                {selectedTicket.status !== 'completed' && (isFieldWorker || user.role === 'admin' || user.role === 'superuser') && (
                  <Button className="flex-1" onClick={() => openTicketModal('action')}>
                    <CheckCircle2 className="w-4 h-4" />
                    Aksi
                  </Button>
                )}
                {canEditTicket && (
                  <Button variant="outline" className="flex-1" onClick={() => openTicketModal('edit')}>
                    <Edit3 className="w-4 h-4" />
                    Edit
                  </Button>
                )}
                {user.role !== 'technician' && user.role !== 'vendor' && selectedTicket.status === 'open' && (
                  <Button
                    className="flex-1 bg-green-600 hover:bg-green-700"
                    disabled={isResendingNotif}
                    onClick={async () => {
                      if (isResendingNotif) return;
                      setIsResendingNotif(true);
                      try {
                        const res = await api.post(`/tickets/${selectedTicket.id}/resend-notification`);
                        if (res.data?.status === 'success') {
                          alert('Notifikasi berhasil dikirim ulang ke Group WhatsApp');
                        } else {
                          alert(res.data?.message || 'Gagal mengirim notifikasi');
                        }
                      } catch (err) {
                        console.error(err);
                        alert('Terjadi kesalahan saat mengirim notifikasi');
                      } finally {
                        setIsResendingNotif(false);
                      }
                    }}
                  >
                    {isResendingNotif ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Mengirim...
                      </>
                    ) : (
                      <>
                        <Phone className="w-4 h-4" />
                        Resend WhatsApp
                      </>
                    )}
                  </Button>
                )}
                <Button variant="outline" className="flex-1" onClick={() => setSelectedTicket(null)}>Tutup</Button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Create Modal */}
      <AnimatePresence>
        {isModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsModalOpen(false)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 20 }}
              className="relative w-full max-w-md bg-white rounded-2xl shadow-2xl overflow-hidden"
            >
              <form onSubmit={handleCreateTicket} onKeyDown={preventImplicitFormSubmit}>
                <div className="p-6 border-b border-gray-100 flex justify-between items-center">
                  <h3 className="text-xl font-bold text-gray-900">Buat Tiket Baru</h3>
                  <button type="button" onClick={() => setIsModalOpen(false)} className="p-2 hover:bg-gray-100 rounded-full">
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="p-6 space-y-4 max-h-[70vh] overflow-y-auto">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Tipe Tiket</label>
                    <Select value={newTicket.type} onChange={e => setNewTicket({ ...newTicket, type: e.target.value as any })}>
                      <option value="installation">Pemasangan Baru</option>
                      <option value="maintenance">Maintenance</option>
                      <option value="dismantle">Dismantle / Pelepasan</option>
                    </Select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Nama Pelanggan</label>
                    <CustomerAutocomplete
                      required
                      value={newTicket.customerName}
                      onChangeText={name => setNewTicket(prev => ({ ...prev, customerName: name, customerId: null }))}
                      onSelect={c => {
                        const locUrl = locationUrlFromCoordinates(c.coordinates);
                        if (locUrl) setLocationErrors(prev => ({ ...prev, newTicket: '' }));
                        setNewTicket(prev => ({
                          ...prev,
                          customerName: c.name,
                          customerId: c.id,
                          billingTag: c.billingTag || prev.billingTag,
                          phone: c.phone || prev.phone,
                          address: c.address || prev.address,
                          locationUrl: locUrl || prev.locationUrl,
                          package: prev.type === 'installation' && c.packageName ? c.packageName : prev.package,
                        }));
                      }}
                    />
                    {newTicket.customerId && (
                      <p className="text-[11px] text-green-600 mt-1">Terhubung ke data pelanggan billing.</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Tag Billing (opsional)</label>
                    <BillingTagSelect value={newTicket.billingTag} tags={billingTags}
                      onChange={tag => setNewTicket({ ...newTicket, billingTag: tag })} />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Telepon (WhatsApp)</label>
                    <Input required value={newTicket.phone} onChange={e => setNewTicket({ ...newTicket, phone: e.target.value })} placeholder="628123456789" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Alamat</label>
                    <textarea
                      className="w-full px-4 py-2 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all min-h-[80px] uppercase"
                      required
                      value={newTicket.address}
                      onChange={e => setNewTicket({ ...newTicket, address: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1 flex items-center justify-between">
                      Lokasi (Link Google Maps / Shareloc) <span className="text-red-500">*</span>
                      {newTicket.locationUrl && extractCoordinates(newTicket.locationUrl) && (
                        <span className="text-[10px] text-green-600 font-bold flex items-center gap-1">
                          <CheckCircle className="w-3 h-3" />
                          Ready
                        </span>
                      )}
                    </label>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <Input
                          id="new-ticket-location"
                          className="pr-10"
                          value={newTicket.locationUrl}
                          onChange={e => { setNewTicket({ ...newTicket, locationUrl: e.target.value }); setLocationErrors(prev => ({ ...prev, newTicket: '' })); }}
                          placeholder="Tempelkan link Google Maps di sini"
                        />
                        {newTicket.locationUrl && (
                          <button
                            type="button"
                            onClick={() => { setNewTicket({ ...newTicket, locationUrl: '' }); setLocationErrors(prev => ({ ...prev, newTicket: '' })); }}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        className="shrink-0 h-10 px-3"
                        title="Check titik lokasi"
                        aria-label="Check titik lokasi"
                        disabled={!newTicket.locationUrl || isResolving}
                        onClick={async () => {
                          if (!newTicket.locationUrl) return;
                          setIsResolving(true);
                          try {
                            const res = await fetch(`/api/resolve-url?url=${encodeURIComponent(newTicket.locationUrl)}`);
                            if (res.ok) {
                              const data = await res.json();
                              setNewTicket({ ...newTicket, locationUrl: data.url });
                            }
                          } catch (err) {
                            console.error(err);
                          } finally {
                            setIsResolving(false);
                          }
                        }}
                      >
                        {isResolving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                      </Button>
                    </div>

                    {newTicket.locationUrl && (
                      <div className="mt-2 space-y-2">
                        {extractCoordinates(newTicket.locationUrl) ? (
                          <div className="p-2 bg-blue-50 rounded-lg border border-blue-100 flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <MapPin className="w-3 h-3 text-blue-600" />
                              <span className="text-[10px] font-mono text-blue-700">
                                {extractCoordinates(newTicket.locationUrl)?.join(', ')}
                              </span>
                            </div>
                            <span className="text-[10px] bg-blue-600 text-white px-1.5 py-0.5 rounded font-bold uppercase tracking-wider">OK</span>
                          </div>
                        ) : (
                          <div className="p-2 bg-amber-50 rounded-lg border border-amber-100 flex items-center gap-2 text-amber-700">
                            <AlertCircle className="w-3 h-3" />
                            <span className="text-[10px] italic">Link tidak mengandung koordinat. Coba klik tombol "Check" di atas.</span>
                          </div>
                        )}
                      </div>
                    )}
                    {locationErrors.newTicket && (
                      <div className="mt-2 p-2 bg-red-50 rounded-lg border border-red-200 flex items-start gap-2 text-red-700">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span className="text-[11px] font-medium">{locationErrors.newTicket}</span>
                      </div>
                    )}
                  </div>
                  {newTicket.type === 'installation' ? (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Paket</label>
                      <Input value={newTicket.package} onChange={e => setNewTicket({ ...newTicket, package: e.target.value })} placeholder="Contoh: 20 Mbps" />
                    </div>
                  ) : newTicket.type === 'dismantle' ? (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Alasan Pelepasan</label>
                      <Textarea
                        className="uppercase"
                        value={newTicket.issue}
                        onChange={e => setNewTicket({ ...newTicket, issue: e.target.value })}
                        placeholder="Contoh: Pelanggan berhenti berlangganan"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Kendala</label>
                      <Textarea
                        className="uppercase"
                        value={newTicket.issue}
                        onChange={e => setNewTicket({ ...newTicket, issue: e.target.value })}
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Teknisi yang Ditugaskan</label>
                    <div className="space-y-2">
                      <div className="flex flex-wrap gap-2 min-h-[36px] p-2 border border-gray-200 rounded-lg bg-gray-50">
                        {newTicket.assignedTechnicianIds.length > 0 ? (
                          newTicket.assignedTechnicianIds.map(id => (
                            <span key={id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-blue-100 text-blue-700">
                              {workerUsers.find(t => t.id === id)?.name || 'Unknown'}
                              <button
                                type="button"
                                onClick={() => setNewTicket({ ...newTicket, assignedTechnicianIds: newTicket.assignedTechnicianIds.filter(tid => tid !== id) })}
                                className="ml-1 text-blue-500 hover:text-blue-800"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ))
                        ) : (
                          <span className="text-sm text-gray-400 italic">Belum ada teknisi dipilih</span>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-1 max-h-[120px] overflow-y-auto border border-gray-200 rounded-lg p-2">
                        {workerUsers.map(tech => (
                          <label key={tech.id} className="flex items-center gap-2 p-1.5 rounded-lg hover:bg-gray-50 cursor-pointer text-sm">
                            <input
                              type="checkbox"
                              checked={newTicket.assignedTechnicianIds.includes(tech.id)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setNewTicket({ ...newTicket, assignedTechnicianIds: [...newTicket.assignedTechnicianIds, tech.id] });
                                } else {
                                  setNewTicket({ ...newTicket, assignedTechnicianIds: newTicket.assignedTechnicianIds.filter(id => id !== tech.id) });
                                }
                              }}
                              className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                            />
                            <span className="truncate">{tech.name}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Catatan / Note</label>
                    <Textarea
                      value={newTicket.notes}
                      onChange={e => setNewTicket({ ...newTicket, notes: e.target.value })}
                      placeholder="Tambahkan catatan tambahan jika ada..."
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Upload Foto / Video Pendukung (Maks 15MB)</label>
                    <div className="mt-1 flex justify-center px-6 pt-5 pb-6 border-2 border-gray-300 border-dashed rounded-xl hover:border-blue-400 transition-colors cursor-pointer relative">
                      <div className="space-y-1 text-center">
                        <Paperclip className="mx-auto h-12 w-12 text-gray-400" />
                        <div className="flex text-sm text-gray-600 justify-center">
                          <span className="relative cursor-pointer bg-white rounded-md font-medium text-blue-600 hover:text-blue-500">
                            {newTicket.attachmentName || "Pilih foto atau video untuk diunggah"}
                          </span>
                        </div>
                        <p className="text-xs text-gray-500">Hanya Foto (JPG, PNG, WEBP, GIF) &amp; Video (MP4, MOV, WEBM) — maks 15MB</p>
                      </div>
                      <input
                        type="file"
                        accept={ALLOWED_MEDIA_ACCEPT}
                        className="absolute inset-0 opacity-0 cursor-pointer"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            if (!isAllowedPhotoOrVideo(file)) {
                              alert("Hanya file foto (JPG, PNG, WEBP, GIF) dan video (MP4, MOV, WEBM) yang diperbolehkan.");
                              e.target.value = "";
                              return;
                            }
                            if (file.size > 15 * 1024 * 1024) {
                              alert("Ukuran file maksimal 15MB");
                              e.target.value = "";
                              return;
                            }
                            const formData = new FormData();
                            formData.append("file", file);
                            setIsUploadingFile(true);
                            try {
                              const res = await fetch("/api/upload", {
                                method: "POST",
                                body: formData,
                              });
                              if (res.ok) {
                                const data = await res.json();
                                setNewTicket((prev) => ({ ...prev, attachmentUrl: data.url, attachmentName: data.name }));
                              } else {
                                const errData = await res.json().catch(() => ({}));
                                alert(errData.message || "Gagal mengunggah file");
                              }
                            } catch (err) {
                              console.error(err);
                              alert("Terjadi kesalahan saat mengunggah file");
                            } finally {
                              setIsUploadingFile(false);
                            }
                          }
                        }}
                      />
                    </div>
                  </div>
                </div>
                <div className="p-6 border-t border-gray-100 bg-gray-50 flex gap-3">
                  <Button 
                    type="submit" 
                    className="flex-1" 
                    disabled={isCreatingTicket || isUploadingFile}
                    onClick={(e) => {
                      if (isCreatingTicketRef.current || isUploadingFile) {
                        e.preventDefault();
                        e.stopPropagation();
                        return false;
                      }
                    }}
                  >
                    {isUploadingFile ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Mengunggah file...
                      </>
                    ) : isCreatingTicket ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Menyimpan...
                      </>
                    ) : (
                      'Simpan Tiket'
                    )}
                  </Button>
                  <Button type="button" variant="outline" className="flex-1" onClick={() => setIsModalOpen(false)} disabled={isCreatingTicket}>Batal</Button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Edit Completed Ticket Modal */}
      <AnimatePresence>
        {isEditTicketModalOpen && selectedTicket && (
          <div className="fixed inset-0 z-[108] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsEditTicketModalOpen(false)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 20 }}
              className="relative w-full max-w-2xl bg-white rounded-2xl shadow-2xl overflow-hidden"
            >
              <form onSubmit={handleEditTicketSubmit} onKeyDown={preventImplicitFormSubmit}>
                <div className="p-6 border-b border-gray-100 flex justify-between items-center">
                  <h3 className="text-xl font-bold text-gray-900">Edit Data Tiket Selesai</h3>
                  <button type="button" onClick={() => setIsEditTicketModalOpen(false)} className="p-2 hover:bg-gray-100 rounded-full">
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="p-6 space-y-4 max-h-[70vh] overflow-y-auto">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Tipe Tiket</label>
                      <Select value={editTicket.type} onChange={e => setEditTicket({ ...editTicket, type: e.target.value as TicketType })}>
                        <option value="installation">Pemasangan Baru</option>
                        <option value="maintenance">Maintenance</option>
                        <option value="dismantle">Dismantle / Pelepasan</option>
                      </Select>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Status</label>
                      <Select value={editTicket.status} onChange={e => setEditTicket({ ...editTicket, status: e.target.value as TicketStatus })}>
                        <option value="open">Open</option>
                        <option value="in-progress">In Progress</option>
                        <option value="completed">Completed</option>
                        <option value="cancelled">Cancelled</option>
                      </Select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Nama Pelanggan</label>
                      <CustomerAutocomplete
                        required
                        value={editTicket.customerName}
                        onChangeText={name => setEditTicket(prev => ({ ...prev, customerName: name, customerId: null }))}
                        onSelect={c => {
                          const locUrl = locationUrlFromCoordinates(c.coordinates);
                          if (locUrl) setLocationErrors(prev => ({ ...prev, editTicket: '' }));
                          setEditTicket(prev => ({
                            ...prev,
                            customerName: c.name,
                            customerId: c.id,
                            billingTag: c.billingTag || prev.billingTag,
                            phone: c.phone || prev.phone,
                            address: c.address || prev.address,
                            locationUrl: locUrl || prev.locationUrl,
                          }));
                        }}
                      />
                      {editTicket.customerId && (
                        <p className="text-[11px] text-green-600 mt-1">Terhubung ke data pelanggan billing.</p>
                      )}
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Tag Billing (opsional)</label>
                      <BillingTagSelect value={editTicket.billingTag} tags={billingTags}
                        onChange={tag => setEditTicket({ ...editTicket, billingTag: tag })} />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Nomor Telepon</label>
                      <Input required value={editTicket.phone} onChange={e => setEditTicket({ ...editTicket, phone: e.target.value })} />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Alamat</label>
                    <Textarea className="uppercase" value={editTicket.address} onChange={e => setEditTicket({ ...editTicket, address: e.target.value })} />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1 flex items-center justify-between">
                      Link Lokasi <span className="text-red-500">*</span>
                      {editTicket.locationUrl && extractCoordinates(editTicket.locationUrl) && (
                        <span className="text-[10px] text-green-600 font-bold flex items-center gap-1">
                          <CheckCircle className="w-3 h-3" />
                          Ready
                        </span>
                      )}
                    </label>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <Input
                          id="edit-ticket-location"
                          className="pr-10"
                          value={editTicket.locationUrl}
                          onChange={e => { setEditTicket({ ...editTicket, locationUrl: e.target.value }); setLocationErrors(prev => ({ ...prev, editTicket: '' })); }}
                          placeholder="Tempelkan link Google Maps di sini"
                        />
                        {editTicket.locationUrl && (
                          <button
                            type="button"
                            onClick={() => { setEditTicket({ ...editTicket, locationUrl: '' }); setLocationErrors(prev => ({ ...prev, editTicket: '' })); }}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        className="shrink-0 h-10 px-3"
                        title="Check titik lokasi"
                        aria-label="Check titik lokasi"
                        disabled={!editTicket.locationUrl || isResolving}
                        onClick={async () => {
                          if (!editTicket.locationUrl) return;
                          setIsResolving(true);
                          try {
                            const res = await fetch(`/api/resolve-url?url=${encodeURIComponent(editTicket.locationUrl)}`);
                            if (res.ok) {
                              const data = await res.json();
                              setEditTicket(prev => ({ ...prev, locationUrl: data.url }));
                              setLocationErrors(prev => ({ ...prev, editTicket: '' }));
                            }
                          } catch (err) {
                            console.error(err);
                          } finally {
                            setIsResolving(false);
                          }
                        }}
                      >
                        {isResolving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                      </Button>
                    </div>
                    {editTicket.locationUrl && (
                      extractCoordinates(editTicket.locationUrl) ? (
                        <div className="mt-2 p-2 bg-blue-50 rounded-lg border border-blue-100 flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <MapPin className="w-3 h-3 text-blue-600" />
                            <span className="text-[10px] font-mono text-blue-700">
                              {extractCoordinates(editTicket.locationUrl)?.join(', ')}
                            </span>
                          </div>
                          <span className="text-[10px] bg-blue-600 text-white px-1.5 py-0.5 rounded font-bold uppercase tracking-wider">OK</span>
                        </div>
                      ) : (
                        <div className="mt-2 p-2 bg-amber-50 rounded-lg border border-amber-100 flex items-center gap-2 text-amber-700">
                          <AlertCircle className="w-3 h-3" />
                          <span className="text-[10px] italic">Link tidak mengandung koordinat. Coba klik tombol "Check" di atas.</span>
                        </div>
                      )
                    )}
                    {locationErrors.editTicket && (
                      <div className="mt-2 p-2 bg-red-50 rounded-lg border border-red-200 flex items-start gap-2 text-red-700">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span className="text-[11px] font-medium">{locationErrors.editTicket}</span>
                      </div>
                    )}
                  </div>
                  {editTicket.type === 'installation' ? (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Paket</label>
                      <Input value={editTicket.package} onChange={e => setEditTicket({ ...editTicket, package: e.target.value, issue: '' })} />
                    </div>
                  ) : editTicket.type === 'dismantle' ? (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Alasan Pelepasan</label>
                      <Textarea className="uppercase" value={editTicket.issue} onChange={e => setEditTicket({ ...editTicket, issue: e.target.value, package: '' })} placeholder="Contoh: Pelanggan berhenti berlangganan" />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Kendala</label>
                      <Textarea className="uppercase" value={editTicket.issue} onChange={e => setEditTicket({ ...editTicket, issue: e.target.value, package: '' })} />
                    </div>
                  )}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Catatan</label>
                    <Textarea value={editTicket.notes} onChange={e => setEditTicket({ ...editTicket, notes: e.target.value })} placeholder="Tambahkan catatan tambahan jika perlu..." />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Pelaksana Pekerjaan</label>
                    <button
                      type="button"
                      onClick={() => setIsTechPickerOpen(true)}
                      className="w-full flex items-center justify-between px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl hover:bg-gray-100 transition-colors"
                    >
                      <div className="flex flex-wrap gap-1">
                        {editTicket.assignedTechnicianIds.length > 0 ? (
                          editTicket.assignedTechnicianIds.map(id => (
                            <span key={id} className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-700">
                              {workerUsers.find(t => t.id === id)?.name}
                            </span>
                          ))
                        ) : (
                          <span className="text-sm text-gray-400 italic">Pilih teknisi...</span>
                        )}
                      </div>
                      <ChevronRight className="w-4 h-4 text-gray-400" />
                    </button>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Upload Foto / Video Pendukung (Maks 15MB)</label>
                    <div className="mt-1 flex justify-center px-6 pt-5 pb-6 border-2 border-gray-300 border-dashed rounded-xl hover:border-blue-400 transition-colors cursor-pointer relative">
                      <div className="space-y-1 text-center">
                        <Paperclip className="mx-auto h-10 w-10 text-gray-400" />
                        <div className="flex text-sm text-gray-600 justify-center">
                          <span className="relative cursor-pointer bg-white rounded-md font-medium text-blue-600 hover:text-blue-500">
                            {editTicket.attachmentName || "Pilih foto atau video untuk diunggah"}
                          </span>
                        </div>
                        <p className="text-xs text-gray-500">Hanya Foto (JPG, PNG, WEBP, GIF) &amp; Video (MP4, MOV, WEBM) — maks 15MB</p>
                      </div>
                      <input
                        type="file"
                        accept={ALLOWED_MEDIA_ACCEPT}
                        className="absolute inset-0 opacity-0 cursor-pointer"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            if (!isAllowedPhotoOrVideo(file)) {
                              alert("Hanya file foto (JPG, PNG, WEBP, GIF) dan video (MP4, MOV, WEBM) yang diperbolehkan.");
                              e.target.value = "";
                              return;
                            }
                            if (file.size > 15 * 1024 * 1024) {
                              alert("Ukuran file maksimal 15MB");
                              e.target.value = "";
                              return;
                            }
                            const formData = new FormData();
                            formData.append("file", file);
                            setIsUploadingFile(true);
                            try {
                              const res = await fetch("/api/upload", {
                                method: "POST",
                                body: formData,
                              });
                              if (res.ok) {
                                const data = await res.json();
                                setEditTicket((prev) => ({ ...prev, attachmentUrl: data.url, attachmentName: data.name }));
                              } else {
                                const errData = await res.json().catch(() => ({}));
                                alert(errData.message || "Gagal mengunggah file");
                              }
                            } catch (err) {
                              console.error(err);
                              alert("Terjadi kesalahan saat mengunggah file");
                            } finally {
                              setIsUploadingFile(false);
                            }
                          }
                        }}
                      />
                    </div>
                  </div>
                </div>
                <div className="p-6 border-t border-gray-100 bg-gray-50 flex gap-3">
                  <Button 
                    type="submit" 
                    className="flex-1" 
                    disabled={isEditingTicket || isUploadingFile}
                    onClick={(e) => {
                      if (isEditingTicketRef.current || isUploadingFile) {
                        e.preventDefault();
                        e.stopPropagation();
                        return false;
                      }
                    }}
                  >
                    {isUploadingFile ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Mengunggah file...
                      </>
                    ) : isEditingTicket ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Menyimpan...
                      </>
                    ) : (
                      'Simpan Perubahan'
                    )}
                  </Button>
                  <Button type="button" variant="outline" className="flex-1" onClick={() => setIsEditTicketModalOpen(false)} disabled={isEditingTicket}>Batal</Button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Report Modal */}
      <AnimatePresence>
        {isReportModalOpen && (
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsReportModalOpen(false)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 20 }}
              className="relative w-full max-w-md bg-white rounded-2xl shadow-2xl overflow-hidden"
            >
              <form onSubmit={handleUpdateTicket} onKeyDown={preventImplicitFormSubmit}>
                <div className="p-6 border-b border-gray-100 flex justify-between items-center">
                  <h3 className="text-xl font-bold text-gray-900">{ticketModalMode === 'edit' ? 'Edit Data Tiket' : 'Aksi / Laporan Penanganan'}</h3>
                  <button type="button" onClick={() => setIsReportModalOpen(false)} className="p-2 hover:bg-gray-100 rounded-full">
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="p-6 space-y-4 max-h-[70vh] overflow-y-auto">
                  {ticketModalMode === 'edit' && (
                  <div className="p-4 rounded-xl border border-blue-100 bg-blue-50/40 space-y-3">
                    <div className="flex items-center gap-2 text-blue-700 font-bold text-sm">
                      <Edit3 className="w-4 h-4" />
                      Edit Data Tiket
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Tipe Tiket</label>
                      <Select value={report.type} onChange={e => setReport({ ...report, type: e.target.value as TicketType })}>
                        <option value="installation">Pemasangan Baru</option>
                        <option value="maintenance">Maintenance</option>
                        <option value="dismantle">Dismantle / Pelepasan</option>
                      </Select>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Nama Pelanggan</label>
                        <CustomerAutocomplete
                          required
                          value={report.customerName}
                          onChangeText={name => setReport(prev => ({ ...prev, customerName: name, customerId: null }))}
                          onSelect={c => {
                            const locUrl = locationUrlFromCoordinates(c.coordinates);
                            if (locUrl) setLocationErrors(prev => ({ ...prev, report: '' }));
                            setReport(prev => ({
                              ...prev,
                              customerName: c.name,
                              customerId: c.id,
                              billingTag: c.billingTag || prev.billingTag,
                              phone: c.phone || prev.phone,
                              address: c.address || prev.address,
                              locationUrl: locUrl || prev.locationUrl,
                            }));
                          }}
                        />
                        {report.customerId && (
                          <p className="text-[11px] text-green-600 mt-1">Terhubung ke data pelanggan billing.</p>
                        )}
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Tag Billing (opsional)</label>
                        <BillingTagSelect value={report.billingTag} tags={billingTags}
                          onChange={tag => setReport({ ...report, billingTag: tag })} />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Telepon</label>
                        <Input required value={report.phone} onChange={e => setReport({ ...report, phone: e.target.value })} />
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Alamat</label>
                      <Input required className="uppercase" value={report.address} onChange={e => setReport({ ...report, address: e.target.value })} />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1 flex items-center justify-between">
                        Lokasi (Link Google Maps / Shareloc) <span className="text-red-500">*</span>
                        {report.locationUrl && extractCoordinates(report.locationUrl) && (
                          <span className="text-[10px] text-green-600 font-bold flex items-center gap-1">
                            <CheckCircle className="w-3 h-3" />
                            Ready
                          </span>
                        )}
                      </label>
                      <div className="flex gap-2">
                        <div className="relative flex-1">
                          <Input
                            id="report-location"
                            className="pr-10"
                            value={report.locationUrl}
                            onChange={e => { setReport({ ...report, locationUrl: e.target.value }); setLocationErrors(prev => ({ ...prev, report: '' })); }}
                            placeholder="Tempelkan link Google Maps di sini"
                          />
                          {report.locationUrl && (
                            <button
                              type="button"
                              onClick={() => { setReport({ ...report, locationUrl: '' }); setLocationErrors(prev => ({ ...prev, report: '' })); }}
                              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          className="shrink-0 h-10 px-3"
                          title="Check titik lokasi"
                          aria-label="Check titik lokasi"
                          disabled={!report.locationUrl || isResolving}
                          onClick={async () => {
                            if (!report.locationUrl) return;
                            setIsResolving(true);
                            try {
                              const res = await fetch(`/api/resolve-url?url=${encodeURIComponent(report.locationUrl)}`);
                              if (res.ok) {
                                const data = await res.json();
                                setReport({ ...report, locationUrl: data.url });
                              }
                            } catch (err) {
                              console.error(err);
                            } finally {
                              setIsResolving(false);
                            }
                          }}
                        >
                          {isResolving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                        </Button>
                      </div>
                      {report.locationUrl && !extractCoordinates(report.locationUrl) && (
                        <div className="mt-2 p-2 bg-amber-50 rounded-lg border border-amber-100 flex items-center gap-2 text-amber-700">
                          <AlertCircle className="w-3 h-3" />
                          <span className="text-[10px] italic">Link tidak mengandung koordinat. Coba klik tombol "Check" di atas.</span>
                        </div>
                      )}
                      {locationErrors.report && (
                        <div className="mt-2 p-2 bg-red-50 rounded-lg border border-red-200 flex items-start gap-2 text-red-700">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span className="text-[11px] font-medium">{locationErrors.report}</span>
                        </div>
                      )}
                    </div>
                    {report.type === 'installation' ? (
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Paket</label>
                        <Input value={report.package} onChange={e => setReport({ ...report, package: e.target.value, issue: '' })} />
                      </div>
                    ) : report.type === 'dismantle' ? (
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Alasan Pelepasan</label>
                        <textarea className="w-full px-4 py-2 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all min-h-[80px] uppercase" value={report.issue} onChange={e => setReport({ ...report, issue: e.target.value, package: '' })} placeholder="Contoh: Pelanggan berhenti berlangganan" />
                      </div>
                    ) : (
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Kendala</label>
                        <textarea className="w-full px-4 py-2 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all min-h-[80px] uppercase" value={report.issue} onChange={e => setReport({ ...report, issue: e.target.value, package: '' })} />
                      </div>
                    )}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Teknisi yang Ditugaskan</label>
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-2 min-h-[36px] p-2 border border-gray-200 rounded-lg bg-white">
                          {report.assignedTechnicianIds.length > 0 ? (
                            report.assignedTechnicianIds.map(id => (
                              <span key={id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-blue-100 text-blue-700">
                                {workerUsers.find(t => t.id === id)?.name || 'Unknown'}
                                <button
                                  type="button"
                                  onClick={() => setReport({ ...report, assignedTechnicianIds: report.assignedTechnicianIds.filter(tid => tid !== id) })}
                                  className="ml-1 text-blue-500 hover:text-blue-800"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </span>
                            ))
                          ) : (
                            <span className="text-sm text-gray-400 italic">Belum ada teknisi dipilih</span>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-1 max-h-[120px] overflow-y-auto border border-gray-200 rounded-lg p-2 bg-white">
                          {workerUsers.map(tech => (
                            <label key={tech.id} className="flex items-center gap-2 p-1.5 rounded-lg hover:bg-gray-50 cursor-pointer text-sm">
                              <input
                                type="checkbox"
                                checked={report.assignedTechnicianIds.includes(tech.id)}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setReport({ ...report, assignedTechnicianIds: [...report.assignedTechnicianIds, tech.id] });
                                  } else {
                                    setReport({ ...report, assignedTechnicianIds: report.assignedTechnicianIds.filter(id => id !== tech.id) });
                                  }
                                }}
                                className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                              />
                              <span className="truncate">{tech.name}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Catatan Lapor</label>
                      <textarea className="w-full px-4 py-2 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all min-h-[80px]" value={report.notes} onChange={e => setReport({ ...report, notes: e.target.value })} />
                    </div>
                    {report.type === 'installation' && (
                      <label className="flex items-center gap-3 p-3 bg-white rounded-xl border border-blue-100 cursor-pointer">
                        <input
                          type="checkbox"
                          className="w-5 h-5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                          checked={report.billingEntered}
                          onChange={e => setReport({ ...report, billingEntered: e.target.checked })}
                        />
                        <span className="text-sm font-medium text-gray-700">Sudah di-entry ke billing</span>
                      </label>
                    )}
                  </div>
                  )}
                  {ticketModalMode === 'action' && (
                  <>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Status Akhir</label>
                    <Select value={report.status} onChange={e => setReport({ ...report, status: e.target.value as any })}>
                      <option value="completed">Selesai</option>
                      <option value="in-progress">Sedang Dikerjakan</option>
                      <option value="cancelled">Dibatalkan</option>
                    </Select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Laporan</label>
                <Textarea
                  className="min-h-[120px]"
                  required
                  placeholder="Tuliskan laporan pekerjaan di sini..."
                  value={report.report}
                  onChange={e => setReport({ ...report, report: e.target.value })}
                />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Catatan Tambahan</label>
                    <Textarea
                      className="min-h-[96px]"
                      placeholder="Tambahkan catatan tambahan di sini..."
                      value={report.technicianNotes}
                      onChange={e => setReport({ ...report, technicianNotes: e.target.value })}
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Pelaksana Pekerjaan</label>
                    {isVendor ? (
                      <div className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl">
                        <div className="flex flex-wrap gap-1">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700">
                            {user.name}
                          </span>
                        </div>
                        <p className="mt-2 text-xs text-gray-500">Role vendor otomatis tercatat atas nama vendor login dan tidak memilih teknisi.</p>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setIsTechPickerOpen(true)}
                        className="w-full flex items-center justify-between px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl hover:bg-gray-100 transition-colors"
                      >
                        <div className="flex flex-wrap gap-1">
                          {report.assignedTechnicianIds.length > 0 ? (
                            report.assignedTechnicianIds.map(id => (
                              <span key={id} className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-700">
                                {workerUsers.find(t => t.id === id)?.name}
                              </span>
                            ))
                          ) : (
                            <span className="text-sm text-gray-400 italic">Pilih teknisi...</span>
                          )}
                        </div>
                        <ChevronRight className="w-4 h-4 text-gray-400" />
                      </button>
                    )}
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Upload Media Pendukung (Maks 10MB)</label>
                    <div className="mt-1 flex justify-center px-6 pt-5 pb-6 border-2 border-gray-300 border-dashed rounded-xl hover:border-blue-400 transition-colors cursor-pointer relative">
                      <div className="space-y-1 text-center">
                        <Paperclip className="mx-auto h-10 w-10 text-gray-400" />
                        <div className="flex text-sm text-gray-600 justify-center">
                          <span className="relative cursor-pointer bg-white rounded-md font-medium text-blue-600 hover:text-blue-500">
                            {report.reportAttachmentName || "Pilih foto atau video bukti"}
                          </span>
                        </div>
                        <p className="text-xs text-gray-500">Hanya Foto (JPG, PNG, WEBP, GIF) &amp; Video (MP4, MOV, WEBM) — maks 15MB</p>
                      </div>
                      <input
                        type="file"
                        accept={ALLOWED_MEDIA_ACCEPT}
                        className="absolute inset-0 opacity-0 cursor-pointer"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            if (!isAllowedPhotoOrVideo(file)) {
                              alert("Hanya file foto (JPG, PNG, WEBP, GIF) dan video (MP4, MOV, WEBM) yang diperbolehkan.");
                              e.target.value = "";
                              return;
                            }
                            if (file.size > 15 * 1024 * 1024) {
                              alert("Ukuran file maksimal 15MB");
                              e.target.value = "";
                              return;
                            }
                            const formData = new FormData();
                            formData.append("file", file);
                            setIsUploadingFile(true);
                            try {
                              const res = await fetch("/api/upload", {
                                method: "POST",
                                body: formData,
                              });
                              if (res.ok) {
                                const data = await res.json();
                                setReport((prev) => ({ ...prev, reportAttachmentUrl: data.url, reportAttachmentName: data.name }));
                              } else {
                                const errData = await res.json().catch(() => ({}));
                                alert(errData.message || "Gagal mengunggah file");
                              }
                            } catch (err) {
                              console.error(err);
                              alert("Terjadi kesalahan saat mengunggah file");
                            } finally {
                              setIsUploadingFile(false);
                            }
                          }
                        }}
                      />
                    </div>
                  </div>
                  </>
                  )}
                </div>
                <div className="p-6 border-t border-gray-100 bg-gray-50 flex gap-3">
                  <Button 
                    type="submit" 
                    className="flex-1" 
                    disabled={isUpdatingTicket || isUploadingFile}
                    onClick={(e) => {
                      if (isUpdatingTicketRef.current || isUploadingFile) {
                        e.preventDefault();
                        e.stopPropagation();
                        return false;
                      }
                    }}
                  >
                    {isUploadingFile ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Mengunggah file...
                      </>
                    ) : isUpdatingTicket ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Menyimpan...
                      </>
                    ) : (
                      ticketModalMode === 'edit' ? 'Simpan Perubahan' : 'Kirim Laporan'
                    )}
                  </Button>
                  <Button type="button" variant="outline" className="flex-1" onClick={() => setIsReportModalOpen(false)} disabled={isUpdatingTicket}>Batal</Button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Technician Picker Popup */}
      <AnimatePresence>
        {isTechPickerOpen && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsTechPickerOpen(false)}
              className="absolute inset-0 bg-black/40 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-sm bg-white rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="p-4 border-b border-gray-100 flex justify-between items-center">
                <h4 className="font-bold text-gray-900">Pilih Teknisi</h4>
                <button onClick={() => setIsTechPickerOpen(false)} className="p-1 hover:bg-gray-100 rounded-full">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-4 max-h-[60vh] overflow-y-auto space-y-2">
                {technicians.map(t => (
                  <label key={t.id} className="flex items-center justify-between p-3 rounded-xl border border-gray-100 hover:bg-blue-50 transition-colors cursor-pointer">
                    <span className="font-medium text-gray-700">{t.name}</span>
                    <input
                      type="checkbox"
                      className="w-5 h-5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                      checked={(isEditTicketModalOpen ? editTicket.assignedTechnicianIds : report.assignedTechnicianIds).includes(t.id)}
                      onChange={(e) => {
                        const sourceIds = isEditTicketModalOpen ? editTicket.assignedTechnicianIds : report.assignedTechnicianIds;
                        const ids = e.target.checked
                          ? [...sourceIds, t.id]
                          : sourceIds.filter(id => id !== t.id);

                        if (isEditTicketModalOpen) {
                          setEditTicket({ ...editTicket, assignedTechnicianIds: ids });
                        } else {
                          setReport({ ...report, assignedTechnicianIds: ids });
                        }
                      }}
                    />
                  </label>
                ))}
              </div>
              <div className="p-4 border-t border-gray-100 bg-gray-50">
                <Button className="w-full" onClick={() => setIsTechPickerOpen(false)}>Selesai</Button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

function DetailItem({ icon: Icon, label, value }: { icon: any; label: string; value: string }) {
  return (
    <div className="flex items-start gap-4">
      <div className="w-10 h-10 rounded-xl bg-gray-50 flex items-center justify-center shrink-0">
        <Icon className="w-5 h-5 text-gray-400" />
      </div>
      <div>
        <p className="text-xs text-gray-500 font-bold uppercase tracking-wider">{label}</p>
        <p className="text-gray-900 font-medium">{value}</p>
      </div>
    </div>
  );
}

function MediaPlayer({ url, name }: { url: string; name?: string }) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const fileName = name || url.split('/').pop() || 'Lampiran';
  const extMatch = fileName.match(/\.([a-z0-9]+)$/i);
  const ext = extMatch ? extMatch[1].toUpperCase() : 'FILE';
  const isImage = /\.(jpg|jpeg|png|gif|webp|bmp|svg)$/i.test(fileName);
  const isVideo = /\.(mp4|webm|ogg|mov)$/i.test(fileName);
  const isAudio = /\.(mp3|wav|m4a|aac)$/i.test(fileName);
  const isPdf = /\.pdf$/i.test(fileName);

  const toggleFullscreen = () => {
    if (isImage || isVideo) {
      setIsFullscreen(!isFullscreen);
    }
  };

  return (
    <>
      {isImage && (
        <div
          className="mt-3 rounded-xl overflow-hidden border border-gray-200 shadow-sm cursor-pointer group relative"
          onClick={toggleFullscreen}
        >
          <img src={url} alt={name} className="w-full h-auto object-cover max-h-[300px]" referrerPolicy="no-referrer" />
          <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center">
            <Maximize className="w-8 h-8 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
          </div>
        </div>
      )}

      {isVideo && (
        <div className="mt-3 rounded-xl overflow-hidden border border-gray-200 bg-black shadow-sm relative group">
          <video src={url} controls className="w-full h-auto max-h-[300px]" />
          <button
            onClick={toggleFullscreen}
            className="absolute top-2 right-2 p-1.5 bg-black/50 text-white rounded-lg opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/70"
          >
            <Maximize className="w-4 h-4" />
          </button>
        </div>
      )}

      {isAudio && (
        <div className="mt-3 p-4 bg-gray-100 rounded-xl border border-gray-200 shadow-sm">
          <audio src={url} controls className="w-full" />
        </div>
      )}

      {!isImage && !isVideo && !isAudio && (
        <div className="mt-3 p-3 bg-blue-50/70 rounded-xl border border-blue-100 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="px-2 py-1 rounded-md bg-blue-600 text-white text-[10px] font-bold tracking-wide flex-shrink-0">
              {ext}
            </span>
            <span className="text-xs text-blue-900 font-medium truncate">{fileName}</span>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {isPdf && (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-lg hover:bg-blue-50 transition-colors"
              >
                Buka
              </a>
            )}
            <a
              href={url}
              download={fileName}
              className="px-2.5 py-1 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors inline-flex items-center gap-1"
            >
              <Download className="w-3 h-3" />
              Unduh
            </a>
          </div>
        </div>
      )}

      <AnimatePresence>
        {isFullscreen && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={toggleFullscreen}
              className="absolute inset-0 bg-black/90 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="relative max-w-full max-h-full z-10 flex flex-col items-center"
            >
              <button
                onClick={toggleFullscreen}
                className="absolute -top-12 right-0 p-2 text-white hover:bg-white/10 rounded-full transition-colors"
              >
                <X className="w-8 h-8" />
              </button>

              {isImage && (
                <img
                  src={url}
                  alt={name}
                  className="max-w-full max-h-[85vh] object-contain rounded-lg shadow-2xl"
                  referrerPolicy="no-referrer"
                />
              )}

              {isVideo && (
                <video
                  src={url}
                  controls
                  autoPlay
                  className="max-w-full max-h-[85vh] rounded-lg shadow-2xl"
                />
              )}

              <div className="mt-4 text-white text-center">
                <p className="text-sm font-medium">{name}</p>
                <a
                  href={url}
                  download={name}
                  className="inline-flex items-center gap-2 mt-2 px-4 py-2 bg-white/10 hover:bg-white/20 rounded-lg transition-colors text-xs"
                  onClick={(e) => e.stopPropagation()}
                >
                  <Download className="w-4 h-4" />
                  Unduh File
                </a>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}

function ExportView({ tickets, users }: { tickets: Ticket[]; users: User[] }) {
  const [selectedMonth, setSelectedMonth] = useState(format(new Date(), 'yyyy-MM'));

  // Only allow last 3 months
  const months = [0, 1, 2].map(i => {
    const d = subMonths(new Date(), i);
    return {
      value: format(d, 'yyyy-MM'),
      label: format(d, 'MMMM yyyy')
    };
  });

  const handleExport = () => {
    const filtered = tickets.filter(t => format(parseISO(t.createdAt), 'yyyy-MM') === selectedMonth);

    const formatTicket = (t: Ticket) => {
      const techNames = t.assignedTechnicianIds?.map(id => users.find(u => u.id === id)?.name).join(', ') || users.find(u => u.id === t.technicianId)?.name || '-';
      const duration = t.completedAt ? `${differenceInMinutes(parseISO(t.completedAt), parseISO(t.createdAt))} menit` : '-';

      return {
        'Ticket ID': t.id,
        'WaktuLapor': format(parseISO(t.createdAt), 'yyyy-MM-dd HH:mm:ss'),
        'NamaPelanggan': t.customerName,
        'Alamat': t.address,
        'Kontak': t.phone,
        'Kendala': t.type === 'maintenance' ? t.issue : (t.package || '-'),
        'ShareLoc': t.locationUrl || '-',
        'CatatanLapor': t.notes || '-',
        'LampiranLapor': t.attachmentUrl || '-',
        'Status': t.status,
        'NamaTeknisi': techNames,
        'WaktuTangani': t.completedAt ? format(parseISO(t.completedAt), 'yyyy-MM-dd HH:mm:ss') : '-',
        'Solusi/Tindakan': t.report || '-',
        'CatatanTeknisi': t.technicianNotes || '-',
        'LampiranTeknisi': t.reportAttachmentUrl || '-',
        'Durasi': duration
      };
    };

    const maintenance = filtered.filter(t => t.type === 'maintenance').map(formatTicket);
    const installation = filtered.filter(t => t.type === 'installation').map(formatTicket);

    const wb = XLSX.utils.book_new();
    const wsM = XLSX.utils.json_to_sheet(maintenance);
    const wsI = XLSX.utils.json_to_sheet(installation);

    XLSX.utils.book_append_sheet(wb, wsM, 'Maintenance');
    XLSX.utils.book_append_sheet(wb, wsI, 'Pemasangan');

    XLSX.writeFile(wb, `Rekap_Tiket_${selectedMonth}.xlsx`);
  };

  return (
    <Card className="p-8 max-w-2xl mx-auto">
      <div className="text-center mb-8">
        <div className="w-16 h-16 bg-blue-100 rounded-2xl flex items-center justify-center text-blue-600 mx-auto mb-4">
          <Download className="w-8 h-8" />
        </div>
        <h3 className="text-2xl font-bold text-gray-900">Export Rekap Tiket</h3>
        <p className="text-gray-500 mt-2">Pilih bulan untuk mengunduh rekap tiket (Maksimal 3 bulan terakhir)</p>
      </div>

      <div className="space-y-6">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">Pilih Bulan</label>
          <Select value={selectedMonth} onChange={e => setSelectedMonth(e.target.value)}>
            {months.map(m => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </Select>
        </div>

        <Button className="w-full py-4 text-lg" onClick={handleExport}>
          <Download className="w-5 h-5" />
          Download Excel
        </Button>

        <div className="p-4 bg-yellow-50 rounded-xl border border-yellow-100 flex gap-3">
          <AlertCircle className="w-5 h-5 text-yellow-600 shrink-0" />
          <p className="text-xs text-yellow-700">
            Data tiket akan dihapus otomatis setelah 3 bulan. Pastikan Anda telah mengunduh rekap bulanan sebelum data dihapus.
          </p>
        </div>
      </div>
    </Card>
  );
}

function ReportsView({ tickets, users }: { tickets: Ticket[]; users: User[] }) {
  const [selectedTech, setSelectedTech] = useState('all');
  const [selectedMonth, setSelectedMonth] = useState(format(new Date(), 'yyyy-MM'));
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);

  const technicians = users.filter(u => u.role === 'technician' || u.role === 'vendor' || !u.role);

  const handleExport = () => {
    const data = filteredTickets.map(t => {
      const tech = users.find(u => u.id === t.technicianId);
      const assignedTechs = t.assignedTechnicianIds?.map(id => users.find(u => u.id === id)?.name).filter(Boolean).join(', ');

      const createdAt = parseISO(t.createdAt);
      const completedAt = t.completedAt ? parseISO(t.completedAt) : null;
      const duration = completedAt ? differenceInMinutes(completedAt, createdAt) : '-';

      return {
        'Ticket ID': t.id,
        'Waktu Lapor': format(createdAt, 'yyyy-MM-dd HH:mm:ss'),
        'Tipe': t.type === 'installation' ? 'Pemasangan' : 'Maintenance',
        'Nama Pelanggan': t.customerName,
        'Alamat': t.address,
        'Kontak': t.phone,
        'Kendala/Paket': t.type === 'maintenance' ? t.issue : t.package,
        'ShareLoc': t.locationUrl || '-',
        'Catatan Lapor': t.notes || '-',
        'Lampiran Lapor': t.attachmentUrl ? `${window.location.origin}${t.attachmentUrl}` : '-',
        'Status': t.status,
        'Teknisi Utama': tech?.name || '-',
        'Tim Teknisi': assignedTechs || '-',
        'Waktu Tangani': completedAt ? format(completedAt, 'yyyy-MM-dd HH:mm:ss') : '-',
        'Solusi/Tindakan': t.report || '-',
        'Catatan Teknisi': t.technicianNotes || '-',
        'Lampiran Teknisi': t.reportAttachmentUrl ? `${window.location.origin}${t.reportAttachmentUrl}` : '-',
        'Durasi (Menit)': duration
      };
    });

    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Laporan Pekerjaan");
    XLSX.writeFile(wb, `Laporan_GekaNet_${selectedMonth}.xlsx`);
  };

  const filteredTickets = tickets.filter(t => {
    const date = parseISO(t.createdAt);
    const monthMatch = format(date, 'yyyy-MM') === selectedMonth;
    const techMatch = selectedTech === 'all' || t.technicianId === selectedTech || t.assignedTechnicianIds?.includes(selectedTech);
    return monthMatch && techMatch;
  });

  const stats = {
    total: filteredTickets.length,
    completed: filteredTickets.filter(t => t.status === 'completed').length,
    maintenance: filteredTickets.filter(t => t.type === 'maintenance').length,
    installation: filteredTickets.filter(t => t.type === 'installation').length,
  };

  return (
    <motion.div
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      className="space-y-6"
    >
      <Card className="p-6">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1">
            <label className="block text-sm font-medium text-gray-700 mb-1">Filter Teknisi</label>
            <Select value={selectedTech} onChange={e => setSelectedTech(e.target.value)}>
              <option value="all">Semua Teknisi</option>
              {technicians.map(t => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </Select>
          </div>
          <div className="flex-1">
            <label className="block text-sm font-medium text-gray-700 mb-1">Bulan</label>
            <Input type="month" value={selectedMonth} onChange={e => setSelectedMonth(e.target.value)} />
          </div>
          <div className="flex items-end">
            <Button
              onClick={handleExport}
              className="w-full sm:w-auto bg-green-600 hover:bg-green-700"
              disabled={filteredTickets.length === 0}
            >
              <Download className="w-4 h-4" />
              Export Excel
            </Button>
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard title="Total Pekerjaan" value={stats.total} icon={TicketIcon} color="blue" />
        <StatCard title="Selesai" value={stats.completed} icon={CheckCircle2} color="green" />
        <StatCard title="Pemasangan" value={stats.installation} icon={Plus} color="blue" />
        <StatCard title="Maintenance" value={stats.maintenance} icon={Settings} color="orange" />
      </div>

      <Card className="p-6">
        <h3 className="text-lg font-bold text-gray-900 mb-6">Rincian Kinerja</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="text-xs font-bold text-gray-400 uppercase tracking-wider border-b border-gray-100">
                <th className="pb-4 px-4">Teknisi</th>
                <th className="pb-4 px-4">Pemasangan</th>
                <th className="pb-4 px-4">Maintenance</th>
                <th className="pb-4 px-4">Total</th>
                <th className="pb-4 px-4">Selesai</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {technicians.filter(tech => selectedTech === 'all' || tech.id === selectedTech).map(tech => {
                const techTickets = filteredTickets.filter(t => t.technicianId === tech.id || t.assignedTechnicianIds?.includes(tech.id));
                return (
                  <tr key={tech.id} className="text-sm text-gray-600 hover:bg-gray-50 transition-colors">
                    <td className="py-4 px-4 font-bold text-gray-900">{tech.name}</td>
                    <td className="py-4 px-4">{techTickets.filter(t => t.type === 'installation').length}</td>
                    <td className="py-4 px-4">{techTickets.filter(t => t.type === 'maintenance').length}</td>
                    <td className="py-4 px-4 font-bold">{techTickets.length}</td>
                    <td className="py-4 px-4">
                      <Badge variant="success">{techTickets.filter(t => t.status === 'completed').length}</Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="p-6">
        <h3 className="text-lg font-bold text-gray-900 mb-6">Daftar Pekerjaan</h3>
        <div className="space-y-4">
          {filteredTickets.map(ticket => (
            <div
              key={ticket.id}
              className="flex items-center justify-between p-4 rounded-xl border border-gray-100 hover:bg-gray-50 transition-colors cursor-pointer group"
              onClick={() => setSelectedTicket(ticket)}
            >
              <div className="flex items-center gap-4">
                <div className={cn(
                  "w-10 h-10 rounded-lg flex items-center justify-center",
                  ticket.type === 'installation' ? "bg-blue-100 text-blue-600" : ticket.type === 'dismantle' ? "bg-red-100 text-red-600" : "bg-orange-100 text-orange-600"
                )}>
                  {ticket.type === 'installation' ? <Plus className="w-5 h-5" /> : ticket.type === 'dismantle' ? <Trash2 className="w-5 h-5" /> : <Settings className="w-5 h-5" />}
                </div>
                <div>
                  <p className="font-bold text-gray-900 group-hover:text-blue-600 transition-colors">{ticket.customerName}</p>
                  <p className="text-xs text-gray-500">{ticket.address}</p>
                </div>
              </div>
              <div className="text-right flex items-center gap-4">
                <div className="hidden sm:block">
                  <Badge variant={ticket.status === 'completed' ? 'success' : 'warning'}>
                    {ticket.status}
                  </Badge>
                  <p className="text-[10px] text-gray-400 mt-1">{format(parseISO(ticket.createdAt), 'd MMM yyyy')}</p>
                </div>
                <ChevronRight className="w-4 h-4 text-gray-300 group-hover:text-blue-500 transition-all group-hover:translate-x-1" />
              </div>
            </div>
          ))}
          {filteredTickets.length === 0 && (
            <div className="text-center py-12">
              <div className="w-16 h-16 bg-gray-50 rounded-full flex items-center justify-center mx-auto mb-4">
                <FileText className="w-8 h-8 text-gray-300" />
              </div>
              <p className="text-gray-500">Tidak ada data pekerjaan untuk filter ini</p>
            </div>
          )}
        </div>
      </Card>

      {/* Detail Modal for Reports */}
      <AnimatePresence>
        {selectedTicket && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSelectedTicket(null)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-lg bg-white rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
                <h3 className="text-xl font-bold text-gray-900">Detail Laporan</h3>
                <button onClick={() => setSelectedTicket(null)} className="p-2 hover:bg-gray-200 rounded-full transition-colors">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-6 space-y-6 max-h-[70vh] overflow-y-auto">
                <div className="grid grid-cols-2 gap-4">
                  <div className="p-3 bg-gray-50 rounded-xl">
                    <p className="text-xs text-gray-500 uppercase font-bold mb-1">Status</p>
                    <Badge variant={selectedTicket.status === 'completed' ? 'success' : 'warning'}>{selectedTicket.status}</Badge>
                  </div>
                  <div className="p-3 bg-gray-50 rounded-xl">
                    <p className="text-xs text-gray-500 uppercase font-bold mb-1">Tipe</p>
                    <Badge variant={selectedTicket.type === 'installation' ? 'info' : selectedTicket.type === 'dismantle' ? 'danger' : 'warning'}>{selectedTicket.type === 'installation' ? 'Pemasangan' : selectedTicket.type === 'dismantle' ? 'Dismantle' : 'Maintenance'}</Badge>
                  </div>
                </div>

                <div className="space-y-4">
                  <DetailItem icon={UserIcon} label="Pelanggan" value={selectedTicket.customerName} />
                  <DetailItem icon={Phone} label="Telepon" value={selectedTicket.phone} />
                  <DetailItem icon={MapPin} label="Alamat" value={selectedTicket.address} />

                  <div className="space-y-1">
                    <p className="text-xs text-gray-500 uppercase font-bold flex items-center gap-2">
                      <UserIcon className="w-3 h-3" />
                      Teknisi yang Mengerjakan
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {selectedTicket.assignedTechnicianIds && selectedTicket.assignedTechnicianIds.length > 0 ? (
                        selectedTicket.assignedTechnicianIds.map(id => (
                          <span key={id} className="px-2 py-0.5 rounded-full text-xs font-semibold uppercase tracking-wider bg-blue-100 text-blue-700">
                            {users.find(u => u.id === id)?.name || 'Unknown'}
                          </span>
                        ))
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-xs font-semibold uppercase tracking-wider bg-blue-100 text-blue-700">
                          {users.find(u => u.id === selectedTicket.technicianId)?.name || 'Unassigned'}
                        </span>
                      )}
                    </div>
                  </div>

                  {selectedTicket.attachmentUrl && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between p-3 bg-gray-50 rounded-xl border border-gray-100">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-gray-200 flex items-center justify-center text-gray-600 shrink-0">
                            <Paperclip className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs text-gray-500 uppercase font-bold mb-0.5">Lampiran Lapor</p>
                            <p className="text-sm text-gray-700 truncate">{selectedTicket.attachmentName}</p>
                          </div>
                        </div>
                        <a href={selectedTicket.attachmentUrl} download className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg">
                          <Download className="w-4 h-4" />
                        </a>
                      </div>
                      <MediaPlayer url={selectedTicket.attachmentUrl} name={selectedTicket.attachmentName} />
                    </div>
                  )}

                  {selectedTicket.report && (
                    <div className="p-4 bg-blue-50 rounded-xl border border-blue-100">
                      <p className="text-xs text-blue-600 uppercase font-bold mb-2">Laporan Pekerjaan</p>
                      <p className="text-sm text-gray-700 whitespace-pre-wrap mb-3">{selectedTicket.report}</p>

                      {selectedTicket.reportAttachmentUrl && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between p-2 bg-white rounded-lg border border-blue-100">
                            <div className="flex items-center gap-2 min-w-0">
                              <Paperclip className="w-3 h-3 text-blue-500 shrink-0" />
                              <p className="text-xs text-gray-600 truncate">{selectedTicket.reportAttachmentName}</p>
                            </div>
                            <a href={selectedTicket.reportAttachmentUrl} download className="p-1 text-blue-600 hover:bg-blue-50 rounded">
                              <Download className="w-3 h-3" />
                            </a>
                          </div>
                          <MediaPlayer url={selectedTicket.reportAttachmentUrl} name={selectedTicket.reportAttachmentName} />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

function UsersView({ users, onRefresh }: { users: User[]; onRefresh: () => void }) {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [formData, setFormData] = useState({
    username: '',
    password: 'password',
    role: 'technician' as UserRole,
    name: '',
    phone: '',
  });

  useEffect(() => {
    if (editingUser) {
      setFormData({
        username: editingUser.username,
        password: '', // Empty means no change when editing
        role: editingUser.role,
        name: editingUser.name,
        phone: editingUser.phone || '',
      });
      setIsModalOpen(true);
    } else {
      setFormData({
        username: '',
        password: 'password',
        role: 'technician',
        name: '',
        phone: '',
      });
    }
  }, [editingUser]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      // If editing and password is empty, don't send it to the server
      const dataToSend = { ...formData };
      if (editingUser && !dataToSend.password) {
        delete (dataToSend as any).password;
      }

      if (editingUser) {
        await api.patch(`/users/${editingUser.id}`, dataToSend);
      } else {
        await api.post('/users', dataToSend);
      }

      setIsModalOpen(false);
      setEditingUser(null);
      onRefresh();
    } catch (err) {
      console.error(err);
    }
  };

  const handleDeleteUser = async (id: string) => {
    if (!confirm('Apakah Anda yakin ingin menghapus user ini?')) return;
    try {
      await api.delete(`/users/${id}`);
      onRefresh();
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <p className="text-gray-500">Kelola akses pengguna sistem</p>
        <Button onClick={() => { setEditingUser(null); setIsModalOpen(true); }}>
          <Plus className="w-4 h-4" />
          Tambah User
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {users.map(u => (
          <div key={u.id}>
            <Card className="p-6">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center font-bold text-xl">
                  {u.name.charAt(0)}
                </div>
                <div className="flex-1 min-w-0">
                  <h4 className="font-bold text-gray-900 truncate">{u.name}</h4>
                  <p className="text-xs text-gray-500 capitalize">{u.role}</p>
                </div>
                <Badge variant="info">{u.username}</Badge>
              </div>
              <div className="mt-4 pt-4 border-t border-gray-50 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm text-gray-600">
                  {u.phone && (
                    <>
                      <Phone className="w-4 h-4 text-gray-400" />
                      {u.phone}
                    </>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => setEditingUser(u)}
                    className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                    title="Edit User"
                  >
                    <Settings className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => handleDeleteUser(u.id)}
                    className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                    title="Hapus User"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </Card>
          </div>
        ))}
      </div>

      <AnimatePresence>
        {isModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => { setIsModalOpen(false); setEditingUser(null); }}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-md bg-white rounded-2xl shadow-2xl overflow-hidden"
            >
              <form onSubmit={handleSubmit}>
                <div className="p-6 border-b border-gray-100 flex justify-between items-center">
                  <h3 className="text-xl font-bold text-gray-900">
                    {editingUser ? 'Edit User' : 'Tambah User Baru'}
                  </h3>
                  <button type="button" onClick={() => { setIsModalOpen(false); setEditingUser(null); }} className="p-2 hover:bg-gray-100 rounded-full">
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="p-6 space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Nama Lengkap</label>
                    <Input required value={formData.name} onChange={e => setFormData({ ...formData, name: e.target.value })} />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Username</label>
                    <Input required value={formData.username} onChange={e => setFormData({ ...formData, username: e.target.value })} />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Role</label>
                    <Select value={formData.role} onChange={e => setFormData({ ...formData, role: e.target.value as any })}>
                      <option value="technician">Teknisi</option>
                      <option value="vendor">Vendor</option>
                      <option value="admin">Admin</option>
                      <option value="supervisor">Pengawas</option>
                      <option value="superuser">Super User</option>
                    </Select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Telepon (WhatsApp)</label>
                    <Input value={formData.phone} onChange={e => setFormData({ ...formData, phone: e.target.value })} placeholder="628123456789" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Password {editingUser && <span className="text-xs font-normal text-gray-400">(Kosongkan jika tidak ingin mengubah)</span>}
                    </label>
                    <div className="relative">
                      <Input
                        type={showPassword ? "text" : "password"}
                        required={!editingUser}
                        value={formData.password}
                        onChange={e => setFormData({ ...formData, password: e.target.value })}
                        placeholder={editingUser ? "••••••••" : ""}
                        className="pr-10"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>
                <div className="p-6 border-t border-gray-100 bg-gray-50 flex gap-3">
                  <Button type="submit" className="flex-1">
                    {editingUser ? 'Simpan Perubahan' : 'Simpan User'}
                  </Button>
                  <Button type="button" variant="outline" className="flex-1" onClick={() => { setIsModalOpen(false); setEditingUser(null); }}>Batal</Button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

// Renders a WhatsApp template with sample data so admins can preview the
// message before saving. Mirrors the placeholder logic in server.ts.
const ALLOWED_MEDIA_ACCEPT =
  'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime,video/3gpp';

function isAllowedPhotoOrVideo(file: File): boolean {
  const allowedMimes = new Set([
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'image/gif',
    'video/mp4',
    'video/webm',
    'video/quicktime',
    'video/3gpp',
  ]);
  const allowedExt = /\.(jpg|jpeg|png|webp|gif|mp4|webm|mov|3gp)$/i;
  return allowedMimes.has((file.type || '').toLowerCase()) && allowedExt.test(file.name);
}

type PreviewType = 'installation' | 'maintenance' | 'dismantle' | 'closed';

const PROFESSIONAL_TEMPLATES = {
  templateInstallation:
    '🟦 *[PASANG BARU] #{id}*\n' +
    '────────────────────\n\n' +
    '*Detail Pelanggan:*\n' +
    '• *Nama:* {customerName}\n' +
    '• *Kontak:* {phone}\n' +
    '• *Alamat:* {address}\n' +
    '{location}\n\n' +
    '*Paket Layanan:*\n' +
    '{detail}\n' +
    '{technician}\n' +
    '{notes}\n\n' +
    '*Tautan Tiket:*\n' +
    '{link}',
  templateMaintenance:
    '🟥 *[MAINTENANCE] #{id}*\n' +
    '────────────────────\n\n' +
    '*Detail Pelanggan:*\n' +
    '• *Nama:* {customerName}\n' +
    '• *Kontak:* {phone}\n' +
    '• *Alamat:* {address}\n' +
    '{location}\n\n' +
    '*Deskripsi Kendala:*\n' +
    '{detail}\n' +
    '{technician}\n' +
    '{notes}\n\n' +
    '*Tautan Tiket:*\n' +
    '{link}',
  templateDismantle:
    '🟨 *[DISMANTLE] #{id}*\n' +
    '────────────────────\n\n' +
    '*Detail Pelanggan:*\n' +
    '• *Nama:* {customerName}\n' +
    '• *Kontak:* {phone}\n' +
    '• *Alamat:* {address}\n' +
    '{location}\n\n' +
    '*Alasan Dismantle:*\n' +
    '{detail}\n' +
    '{technician}\n' +
    '{notes}\n\n' +
    '*Tautan Tiket:*\n' +
    '{link}',
  templateClosed:
    '🟩 *[TIKET DITUTUP] #{id}*\n' +
    '────────────────────\n\n' +
    '*Detail Pelanggan:*\n' +
    '• *Nama:* {customerName}\n' +
    '• *Alamat:* {address}\n\n' +
    '*Laporan Penyelesaian:*\n' +
    '• *Jenis:* {type}\n' +
    '• *Teknisi:* {technician}\n' +
    '• *Tindakan:* {report}\n' +
    '{notes}\n\n' +
    '*Tautan Tiket:*\n' +
    '{link}',
};

function replaceSmartPreviewField(
  text: string,
  token: string,
  value: string,
  standaloneLabel: string,
  bareWhenStandalone = false
): string {
  const escaped = token.replace(/[{}]/g, '\\$&');
  const formatLabel = (label: string) =>
    label.endsWith('*') ? `${label.slice(0, -1)}:*` : `${label}:`;
  return text
    .split('\n')
    .flatMap((line) => {
      if (!new RegExp(escaped).test(line)) return [line];
      if (line.trim() === token) {
        return value ? [bareWhenStandalone ? value : `${formatLabel(standaloneLabel)} ${value}`] : [];
      }
      const beforeToken = line.slice(0, line.indexOf(token));
      if (/:\*?\s*$/.test(beforeToken)) {
        return [line.replace(new RegExp(escaped, 'g'), value || '-')];
      }
      const replacement = value ? `\n${formatLabel(standaloneLabel)} ${value}` : '';
      return [line.replace(new RegExp(escaped, 'g'), replacement)];
    })
    .join('\n');
}

function formatTemplatePreview(
  template: string,
  type: PreviewType,
  t: {
    id: number;
    customerName: string;
    address: string;
    phone: string;
    package: string;
    issue: string;
    report: string;
    technicianNotes: string;
    locationUrl: string;
    technicianName: string;
    link: string;
  }
): string {
  if (!template) return '';
  const typeLabel =
    type === 'maintenance'
      ? 'Maintenance'
      : type === 'dismantle'
        ? 'Dismantle / Pelepasan'
        : 'Pemasangan Baru';
  const detailLabel =
    type === 'maintenance' || type === 'dismantle'
      ? t.issue.toUpperCase()
      : t.package;

  let rendered = template
    .replace(/\{type\}/g, typeLabel)
    .replace(/\{id\}/g, String(t.id))
    .replace(/\{customerName\}/g, t.customerName.toUpperCase())
    .replace(/\{address\}/g, t.address.toUpperCase())
    .replace(/\{phone\}/g, t.phone)
    .replace(/\{detail\}/g, detailLabel)
    .replace(/\{report\}/g, t.report);

  rendered = replaceSmartPreviewField(rendered, '{technician}', t.technicianName, '• *Teknisi*');
  rendered = replaceSmartPreviewField(rendered, '{location}', t.locationUrl, '• *Titik Lokasi*');
  rendered = replaceSmartPreviewField(rendered, '{notes}', t.technicianNotes, '• *Catatan*');
  rendered = replaceSmartPreviewField(rendered, '{media}', '', '• *Lampiran*');
  rendered = replaceSmartPreviewField(rendered, '{link}', t.link, '• *Tautan Tiket*', true);

  return rendered
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function SettingsView({ settings, onRefresh, onSettingsSaved, user }: {
  settings: AppSettings | null;
  onRefresh: () => void;
  onSettingsSaved: (settings: AppSettings) => void;
  user: User;
}) {
  // ── WA Monitoring State ─────────────────────────────────────────────────────
  type WAStatus = 'INITIALIZING' | 'QR_READY' | 'CONNECTED' | 'DISCONNECTED';
  const [waStatus, setWaStatus] = useState<WAStatus>('INITIALIZING');
  const [waInfo, setWaInfo] = useState<{ pushname?: string; wid?: string }>({});
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [waActionLoading, setWaActionLoading] = useState(false);
  const [waActionMsg, setWaActionMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const qrIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [waGroups, setWaGroups] = useState<{ id: string; name: string; participants: number }[]>([]);
  const [waGroupsLoading, setWaGroupsLoading] = useState(false);
  const [waGroupsError, setWaGroupsError] = useState<string | null>(null);
  const [showGroupsList, setShowGroupsList] = useState(false);

  // Fetch groups the WA account is in
  const fetchWaGroups = async () => {
    setWaGroupsLoading(true);
    setWaGroupsError(null);
    try {
      const res = await fetch('/api/whatsapp/groups');
      if (!res.ok) {
        const d = await res.json();
        setWaGroupsError(d.error || 'Gagal mengambil daftar grup');
      } else {
        const d = await res.json();
        setWaGroups(d.groups || []);
        setShowGroupsList(true);
      }
    } catch {
      setWaGroupsError('Network error saat mengambil daftar grup');
    } finally {
      setWaGroupsLoading(false);
    }
  };

  // Stop QR polling interval
  const stopQrPolling = () => {
    if (qrIntervalRef.current !== null) {
      clearInterval(qrIntervalRef.current);
      qrIntervalRef.current = null;
    }
  };

  // Fetch status only (no QR) — untuk refresh manual
  const fetchWaStatus = async () => {
    try {
      const res = await fetch('/api/whatsapp/status');
      if (!res.ok) return;
      const data = await res.json();
      setWaStatus(data.status);
      setWaInfo(data.info || {});
    } catch { /* ignore */ }
  };

  // Fetch status + QR — digunakan di dalam polling loop QR modal
  const fetchQrLoop = async () => {
    try {
      const statusRes = await fetch('/api/whatsapp/status');
      if (!statusRes.ok) return;
      const sd = await statusRes.json();
      setWaStatus(sd.status);
      setWaInfo(sd.info || {});
      if (sd.status === 'CONNECTED') {
        // Scan berhasil — tutup modal & hentikan polling
        stopQrPolling();
        setShowQrModal(false);
        setQrDataUrl(null);
      } else if (sd.status === 'QR_READY') {
        const qrRes = await fetch('/api/whatsapp/qr');
        if (qrRes.ok) {
          const qrData = await qrRes.json();
          setQrDataUrl(qrData.qr);
        }
      }
    } catch { /* ignore */ }
  };

  // Buka QR modal + mulai short-lived polling (hanya saat modal terbuka)
  const handleShowQr = async () => {
    setShowQrModal(true);
    setQrDataUrl(null);
    stopQrPolling();
    await fetchQrLoop();
    qrIntervalRef.current = setInterval(fetchQrLoop, 3000);
  };

  // Tutup QR modal + hentikan polling
  const handleCloseQrModal = () => {
    stopQrPolling();
    setShowQrModal(false);
    setQrDataUrl(null);
  };

  // Refresh status manual
  const handleRefreshStatus = async () => {
    setIsRefreshing(true);
    await fetchWaStatus();
    setIsRefreshing(false);
  };

  // Ambil status sekali saat mount — TIDAK ada continuous polling
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    fetchWaStatus();
    return () => stopQrPolling();
  }, []);

  const handleWaLogout = async () => {
    if (!confirm('Yakin ingin logout dari WhatsApp?')) return;
    setWaActionLoading(true);
    try {
      const res = await fetch('/api/whatsapp/logout', { method: 'POST' });
      const d = await res.json();
      if (res.ok) {
        setWaActionMsg({ type: 'success', text: 'Berhasil logout dari WhatsApp' });
        setWaStatus('INITIALIZING');
        setQrDataUrl(null);
      } else {
        setWaActionMsg({ type: 'error', text: d.error || 'Gagal logout' });
      }
    } catch { setWaActionMsg({ type: 'error', text: 'Tidak dapat terhubung ke server' }); }
    finally { setWaActionLoading(false); }
  };

  const handleWaRestart = async () => {
    if (!confirm('Restart koneksi WhatsApp?')) return;
    setWaActionLoading(true);
    try {
      const res = await fetch('/api/whatsapp/restart', { method: 'POST' });
      const d = await res.json();
      if (res.ok) {
        setWaActionMsg({ type: 'success', text: 'WhatsApp client sedang restart...' });
        setWaStatus('INITIALIZING');
        setQrDataUrl(null);
      } else {
        setWaActionMsg({ type: 'error', text: d.error || 'Gagal restart' });
      }
    } catch { setWaActionMsg({ type: 'error', text: 'Tidak dapat terhubung ke server' }); }
    finally { setWaActionLoading(false); }
  };

  const waStatusConfig: Record<WAStatus, { label: string; dotColor: string; bgColor: string; textColor: string }> = {
    INITIALIZING: { label: 'Menginisialisasi...', dotColor: 'bg-yellow-400 animate-pulse', bgColor: 'bg-yellow-50 border-yellow-200', textColor: 'text-yellow-700' },
    QR_READY: { label: 'Menunggu Scan QR', dotColor: 'bg-blue-400 animate-pulse', bgColor: 'bg-blue-50 border-blue-200', textColor: 'text-blue-700' },
    CONNECTED: { label: 'Terhubung', dotColor: 'bg-green-400', bgColor: 'bg-green-50 border-green-200', textColor: 'text-green-700' },
    DISCONNECTED: { label: 'Terputus', dotColor: 'bg-red-400', bgColor: 'bg-red-50 border-red-200', textColor: 'text-red-700' },
  };
  const waCfg = waStatusConfig[waStatus];

  // ── Settings Form State ─────────────────────────────────────────────────────
  const [form, setForm] = useState({
    whatsappGroup: settings?.whatsappGroup || '',
    templateInstallation: settings?.templateInstallation || '',
    templateMaintenance: settings?.templateMaintenance || '',
    templateDismantle: settings?.templateDismantle || '',
    templateClosed: settings?.templateClosed || '',
    mediaRetentionDays: settings?.mediaRetentionDays || 60,
  });
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const [previewType, setPreviewType] = useState<PreviewType>('installation');

  useEffect(() => {
    if (settings) {
      setForm({
        whatsappGroup: settings.whatsappGroup || '',
        templateInstallation: settings.templateInstallation || '',
        templateMaintenance: settings.templateMaintenance || '',
        templateDismantle: settings.templateDismantle || '',
        templateClosed: settings.templateClosed || '',
        mediaRetentionDays: settings.mediaRetentionDays || 60,
      });
    }
  }, [settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMsg('');
    try {
      const settingMap: Record<string, unknown> = {
        whatsapp_group: form.whatsappGroup,
        template_installation: form.templateInstallation,
        template_maintenance: form.templateMaintenance,
        template_dismantle: form.templateDismantle,
        template_closed: form.templateClosed,
        media_retention_days: String(form.mediaRetentionDays),
      };
      await Promise.all(
        Object.entries(settingMap).map(([key, value]) =>
          api.patch(`/settings/${key}`, { value })
        )
      );
      onSettingsSaved({ ...form } as AppSettings);
      setSaveMsg('Pengaturan berhasil disimpan!');
      setTimeout(() => setSaveMsg(''), 3000);
    } catch {
      setSaveMsg('Error koneksi server');
    } finally {
      setSaving(false);
    }
  };

  // ── Message Preview ─────────────────────────────────────────────────────────
  const previewTemplate =
    previewType === 'installation' ? form.templateInstallation
    : previewType === 'maintenance' ? form.templateMaintenance
    : previewType === 'dismantle' ? form.templateDismantle
    : form.templateClosed;

  const previewMessage = formatTemplatePreview(previewTemplate, previewType, {
    id: 1024,
    customerName: 'Budi Santoso',
    address: 'Jl. Merdeka No. 10, Jakarta',
    phone: '081234567890',
    package: 'Paket Internet 50 Mbps',
    issue: 'Internet terputus sejak pagi',
    report: 'Pemasangan selesai, koneksi normal.',
    technicianNotes: 'Gunakan kabel baru.',
    locationUrl: typeof window !== 'undefined' ? `${window.location.origin}/s/a8Kp2x` : 'https://maps.google.com/?q=-6.20,106.81',
    technicianName: 'Andi Technician',
    link: typeof window !== 'undefined' ? `${window.location.origin}/t/1024` : '',
  });

  return (
    <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start">
      <div className={cn('space-y-6 min-w-0', user.role === 'superuser' ? 'xl:col-span-2' : 'xl:col-span-3')}>
      {/* ── WhatsApp Monitoring Card ────────────────────────────────────────── */}
      <Card className="overflow-visible">
        <div className="p-6 border-b border-gray-100 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-green-500 flex items-center justify-center text-white flex-shrink-0">
            <svg viewBox="0 0 24 24" className="w-6 h-6" fill="currentColor">
              <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
            </svg>
          </div>
          <div>
            <h2 className="text-lg font-bold text-gray-900">Monitoring Koneksi WhatsApp</h2>
            <p className="text-sm text-gray-500">Status koneksi WhatsApp menggunakan whatsapp-web.js</p>
          </div>
        </div>
        <div className="p-6 space-y-4">
          {/* Status Badge */}
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-gray-700">Status Koneksi</span>
            <span className={`inline-flex items-center gap-2 px-3 py-1 rounded-full border text-sm font-medium ${waCfg.bgColor} ${waCfg.textColor}`}>
              <span className={`w-2.5 h-2.5 rounded-full ${waCfg.dotColor}`} />
              {waCfg.label}
            </span>
          </div>

          {/* Connected Account Info */}
          {waStatus === 'CONNECTED' && waInfo.pushname && (
            <div className="flex items-center gap-3 p-4 bg-green-50 rounded-xl border border-green-200">
              <div className="w-10 h-10 rounded-full bg-green-200 flex items-center justify-center text-green-700 font-bold text-lg flex-shrink-0">
                {waInfo.pushname.charAt(0).toUpperCase()}
              </div>
              <div>
                <p className="font-semibold text-green-900">{waInfo.pushname}</p>
                {waInfo.wid && <p className="text-sm text-green-700">+{waInfo.wid}</p>}
              </div>
            </div>
          )}

          {/* QR_READY info — QR ditampilkan di modal, bukan inline */}
          {waStatus === 'QR_READY' && (
            <div className="flex items-center gap-3 p-4 bg-blue-50 rounded-xl border border-blue-200">
              <Loader2 className="w-5 h-5 text-blue-500 animate-spin flex-shrink-0" />
              <span className="text-sm text-blue-700">QR Code siap. Klik <strong>Tampilkan QR</strong> untuk login WhatsApp.</span>
            </div>
          )}

          {/* Initializing */}
          {waStatus === 'INITIALIZING' && (
            <div className="flex items-center gap-3 p-4 bg-yellow-50 rounded-xl border border-yellow-200">
              <Loader2 className="w-5 h-5 text-yellow-500 animate-spin flex-shrink-0" />
              <span className="text-sm text-yellow-700">WhatsApp sedang menginisialisasi, harap tunggu...</span>
            </div>
          )}

          {/* Disconnected */}
          {waStatus === 'DISCONNECTED' && (
            <div className="flex items-center gap-3 p-4 bg-red-50 rounded-xl border border-red-200">
              <AlertCircle className="w-5 h-5 text-red-500 flex-shrink-0" />
              <div>
                <p className="text-sm font-medium text-red-700">WhatsApp Terputus</p>
                <p className="text-xs text-red-500 mt-0.5">Klik Restart untuk mencoba menghubungkan kembali</p>
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={handleRefreshStatus} disabled={isRefreshing} className="flex items-center gap-2 text-sm">
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              Refresh Status
            </Button>
            {waStatus !== 'CONNECTED' && (
              <Button variant="secondary" onClick={handleShowQr} disabled={waActionLoading} className="flex items-center gap-2 text-sm">
                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>
                  <path d="M14 14h.01M14 17h.01M17 14h.01M20 14h.01M20 17h.01M17 20h.01M20 20h.01" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
                Tampilkan QR Code
              </Button>
            )}
            <Button variant="outline" onClick={handleWaRestart} disabled={waActionLoading} className="flex items-center gap-2 text-sm">
              <RefreshCw className={`w-4 h-4 ${waActionLoading ? 'animate-spin' : ''}`} />
              Restart WA
            </Button>
            {waStatus === 'CONNECTED' && (
              <Button variant="danger" onClick={handleWaLogout} disabled={waActionLoading} className="flex items-center gap-2 text-sm">
                <LogOut className="w-4 h-4" />
                Logout WA
              </Button>
            )}
          </div>

          {/* Action Message */}
          {waActionMsg && (
            <div className={`flex items-center gap-2 p-3 rounded-lg text-sm border ${waActionMsg.type === 'success' ? 'bg-green-50 text-green-700 border-green-200' : 'bg-red-50 text-red-700 border-red-200'}`}>
              {waActionMsg.type === 'success' ? <CheckCircle className="w-4 h-4 flex-shrink-0" /> : <AlertCircle className="w-4 h-4 flex-shrink-0" />}
              {waActionMsg.text}
              <button onClick={() => setWaActionMsg(null)} className="ml-auto opacity-60 hover:opacity-100">×</button>
            </div>
          )}

          <p className="text-xs text-gray-400">Gunakan tombol <strong>Refresh Status</strong> untuk memperbarui status koneksi secara manual.</p>
        </div>
      </Card>

      {/* ── QR Code Modal ─────────────────────────────────────────────────── */}
      <AnimatePresence>
        {showQrModal && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={handleCloseQrModal}
              className="absolute inset-0 bg-black/70 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="relative bg-white rounded-2xl shadow-2xl overflow-hidden max-w-xs w-full"
            >
              <div className="p-5 border-b border-gray-100 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-green-500 flex items-center justify-center text-white">
                    <svg viewBox="0 0 24 24" className="w-5 h-5" fill="currentColor">
                      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
                    </svg>
                  </div>
                  <h3 className="font-bold text-gray-900">Login WhatsApp</h3>
                </div>
                <button onClick={handleCloseQrModal} className="p-1.5 hover:bg-gray-100 rounded-full transition-colors">
                  <X className="w-5 h-5 text-gray-500" />
                </button>
              </div>
              <div className="p-6 flex flex-col items-center gap-4">
                <div className="text-center">
                  <p className="text-sm font-semibold text-gray-800">Scan QR Code untuk Login</p>
                  <p className="text-xs text-gray-500 mt-1">Buka WhatsApp → Menu → Perangkat Tertaut → Tautkan Perangkat</p>
                </div>
                <div className="bg-gray-50 p-3 rounded-xl border border-gray-200 flex items-center justify-center min-h-[220px] w-full">
                  {qrDataUrl ? (
                    <img src={qrDataUrl} alt="WA QR Code" className="w-52 h-52 object-contain" />
                  ) : waStatus === 'CONNECTED' ? (
                    <div className="flex flex-col items-center gap-2 text-green-600">
                      <CheckCircle className="w-12 h-12" />
                      <p className="text-sm font-semibold">Terhubung!</p>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-2 text-gray-400">
                      <Loader2 className="w-10 h-10 animate-spin" />
                      <p className="text-xs">Memuat QR Code...</p>
                    </div>
                  )}
                </div>
                <p className="text-xs text-gray-400 text-center">
                  {waStatus === 'QR_READY' ? 'QR diperbarui otomatis setiap 3 detik' : waStatus === 'CONNECTED' ? 'Berhasil terhubung!' : 'Menunggu QR Code dari server...'}
                </p>
              </div>
              <div className="px-6 pb-5">
                <Button variant="outline" onClick={handleCloseQrModal} className="w-full text-sm">
                  Tutup
                </Button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ── Billing (eBilling) ──────────────────────────────────────────────── */}
      {(user.role === 'superuser' || user.role === 'admin') && <BillingSettingsSection />}

      {/* ── WhatsApp Settings Form ──────────────────────────────────────────── */}
      {user.role === 'superuser' && (
        <Card>
          <div className="p-6 border-b border-gray-100">
            <h2 className="text-lg font-bold text-gray-900">Pengaturan Notifikasi WhatsApp</h2>
            <p className="text-sm text-gray-500 mt-1">Konfigurasi grup dan template pesan WhatsApp</p>
          </div>
          <form onSubmit={handleSave} className="p-6 space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">ID Grup WhatsApp</label>
              <Input
                value={form.whatsappGroup}
                onChange={e => setForm({ ...form, whatsappGroup: e.target.value })}
                placeholder="Contoh: 628xx...@g.us atau 628xx..."
              />
              <p className="text-xs text-gray-400 mt-1">ID grup untuk menerima notifikasi tiket baru</p>
              <div className="mt-2">
                <Button
                  type="button"
                  variant="outline"
                  className="text-xs py-1 px-3"
                  onClick={fetchWaGroups}
                  disabled={waStatus !== 'CONNECTED' || waGroupsLoading}
                >
                  {waGroupsLoading ? <><Loader2 className="w-3 h-3 animate-spin" /> Memuat...</> : '🔍 Lihat Daftar Grup WA'}
                </Button>
                {waStatus !== 'CONNECTED' && (
                  <span className="ml-2 text-xs text-amber-500">WhatsApp harus CONNECTED untuk melihat daftar grup</span>
                )}
              </div>
              {waGroupsError && (
                <p className="text-xs text-red-500 mt-1">{waGroupsError}</p>
              )}
              {showGroupsList && waGroups.length > 0 && (
                <div className="mt-2 border border-gray-200 rounded-lg max-h-48 overflow-y-auto">
                  <div className="flex items-center justify-between px-3 py-2 bg-gray-50 border-b border-gray-200">
                    <span className="text-xs font-medium text-gray-600">{waGroups.length} grup ditemukan — klik untuk menggunakan</span>
                    <button type="button" onClick={() => setShowGroupsList(false)} className="text-gray-400 hover:text-gray-600"><X className="w-3 h-3" /></button>
                  </div>
                  {waGroups.map(g => (
                    <div
                      key={g.id}
                      className="flex items-center justify-between px-3 py-2 hover:bg-blue-50 cursor-pointer border-b border-gray-100 last:border-0"
                      onClick={() => { setForm(f => ({ ...f, whatsappGroup: g.id })); setShowGroupsList(false); }}
                    >
                      <div>
                        <p className="text-sm font-medium text-gray-800">{g.name}</p>
                        <p className="text-xs text-gray-400 font-mono">{g.id}</p>
                      </div>
                      <span className="text-xs text-gray-400">{g.participants} anggota</span>
                    </div>
                  ))}
                </div>
              )}
              {showGroupsList && waGroups.length === 0 && !waGroupsLoading && (
                <p className="text-xs text-gray-500 mt-1">Tidak ada grup yang ditemukan pada akun WA ini.</p>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Template Pemasangan Baru</label>
              <Textarea
                value={form.templateInstallation}
                onChange={e => setForm({ ...form, templateInstallation: e.target.value })}
                rows={3}
                placeholder="Template pesan untuk tiket pemasangan..."
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Template Maintenance</label>
              <Textarea
                value={form.templateMaintenance}
                onChange={e => setForm({ ...form, templateMaintenance: e.target.value })}
                rows={3}
                placeholder="Template pesan untuk tiket maintenance..."
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Template Dismantle</label>
              <Textarea
                value={form.templateDismantle}
                onChange={e => setForm({ ...form, templateDismantle: e.target.value })}
                rows={3}
                placeholder="Template pesan untuk tiket dismantle..."
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Template Tiket Selesai</label>
              <Textarea
                value={form.templateClosed}
                onChange={e => setForm({ ...form, templateClosed: e.target.value })}
                rows={3}
                placeholder="Template pesan ketika tiket diselesaikan..."
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Retensi Media (hari)</label>
              <Input
                type="number"
                value={form.mediaRetentionDays}
                onChange={e => setForm({ ...form, mediaRetentionDays: parseInt(e.target.value) || 60 })}
                min={1}
                max={365}
              />
            </div>

            <div className="pt-2 flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={saving}>
                {saving ? <><Loader2 className="w-4 h-4 animate-spin" /> Menyimpan...</> : 'Simpan Pengaturan'}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setForm((prev) => ({
                    ...prev,
                    ...PROFESSIONAL_TEMPLATES,
                  }));
                  setSaveMsg('Template profesional dimuat — klik Simpan Pengaturan untuk menerapkan.');
                }}
              >
                Terapkan Template Profesional
              </Button>
              {saveMsg && <span className={`text-sm ${saveMsg.includes('Error') ? 'text-red-600' : 'text-green-600'}`}>{saveMsg}</span>}
            </div>

            <div className="text-xs text-gray-400 space-y-1 pt-2 border-t border-gray-100">
              <p className="font-medium text-gray-500">Variabel template yang tersedia:</p>
              <p>
                <code className="bg-gray-100 px-1 rounded">{'{id}'}</code> ID Tiket &nbsp;
                <code className="bg-gray-100 px-1 rounded">{'{type}'}</code> Jenis Tiket &nbsp;
                <code className="bg-gray-100 px-1 rounded">{'{customerName}'}</code> Pelanggan &nbsp;
                <code className="bg-gray-100 px-1 rounded">{'{phone}'}</code> Kontak &nbsp;
                <code className="bg-gray-100 px-1 rounded">{'{address}'}</code> Alamat
              </p>
              <p>
                <code className="bg-gray-100 px-1 rounded">{'{detail}'}</code> Paket/Kendala/Alasan &nbsp;
                <code className="bg-blue-50 text-blue-700 px-1 rounded border border-blue-200">{'{technician}'}</code> Teknisi &nbsp;
                <code className="bg-blue-50 text-blue-700 px-1 rounded border border-blue-200">{'{location}'}</code> Link Lokasi (otomatis diperpendek)
              </p>
              <p>
                <code className="bg-gray-100 px-1 rounded">{'{report}'}</code> Laporan Teknisi &nbsp;
                <code className="bg-gray-100 px-1 rounded">{'{notes}'}</code> Catatan &nbsp;
                <code className="bg-gray-100 px-1 rounded">{'{media}'}</code> Lampiran &nbsp;
                <code className="bg-gray-100 px-1 rounded">{'{link}'}</code> Short Link Tiket
              </p>
              <p className="text-blue-600 flex items-center gap-1 pt-1">
                <span>📎</span>
                <span>
                  Jika tiket memiliki foto atau video pendukung, media otomatis dikirim ke grup WA dengan notifikasi sebagai caption.
                </span>
              </p>
            </div>
          </form>
        </Card>
      )}
      </div>

      {/* ── Message Preview ─────────────────────────────────────────────────── */}
      {user.role === 'superuser' && (
        <div className="xl:sticky xl:top-20">
          <Card>
            <div className="p-6 border-b border-gray-100 flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-green-500 flex items-center justify-center text-white flex-shrink-0">
                <Eye className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-gray-900">Pratinjau Pesan</h2>
                <p className="text-sm text-gray-500">Contoh pesan WhatsApp yang akan dikirim</p>
              </div>
            </div>
            <div className="p-6 space-y-4">
              <div className="flex flex-wrap gap-1.5">
                {([
                  ['installation', 'Pemasangan'],
                  ['maintenance', 'Maintenance'],
                  ['dismantle', 'Dismantle'],
                  ['closed', 'Selesai'],
                ] as const).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setPreviewType(val)}
                    className={cn(
                      'px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors',
                      previewType === val
                        ? 'bg-green-50 text-green-700 border-green-300'
                        : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50'
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="rounded-2xl bg-[#e5ddd5] p-3">
                <div className="relative bg-[#dcf8c6] rounded-xl rounded-tl-sm px-3 py-2 shadow-sm">
                  <pre className="whitespace-pre-wrap break-words text-sm text-gray-800 font-sans m-0">
                    {previewMessage || 'Template kosong. Isi template di sebelah kiri untuk melihat pratinjau.'}
                  </pre>
                  <div className="text-[10px] text-gray-500 text-right mt-1">12:00 ✓✓</div>
                </div>
              </div>

              <p className="text-xs text-gray-400 leading-relaxed">
                Pratinjau memakai data contoh. Pesan asli memakai data tiket dan nama teknisi sebenarnya.
              </p>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

// ── Default export ─────────────────────────────────────────────────────────
// Wraps AppShell in AuthProvider so the entire app has JWT auth context.
export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AppShell />
      </AuthProvider>
    </ErrorBoundary>
  );
}

function LogsView() {
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetchLogs();
  }, []);

  const fetchLogs = async () => {
    setLoading(true);
    try {
      const res = await api.get<{ data: any[] }>('/logs', { params: { limit: 500 } });
      const rows = (res.data as any)?.data ?? [];
      setLogs(Array.isArray(rows) ? rows : []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="max-w-6xl mx-auto"
    >
      <Card className="p-6">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h3 className="text-xl font-bold text-gray-900 flex items-center gap-2">
              <RefreshCw className={cn("w-5 h-5 text-blue-600", loading && "animate-spin")} />
              Log Aktivitas Sistem
            </h3>
            <p className="text-sm text-gray-500 mt-1">Memantau seluruh aktivitas perubahan data dan akses sistem</p>
          </div>
          <Button variant="outline" onClick={fetchLogs} disabled={loading}>
            <RefreshCw className={cn("w-4 h-4", loading && "animate-spin")} />
            Refresh
          </Button>
        </div>

        <div className="border border-gray-100 rounded-xl overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 border-b border-gray-100">
                <tr>
                  <th className="px-6 py-4 font-bold text-gray-600 uppercase tracking-wider text-[10px]">Waktu</th>
                  <th className="px-6 py-4 font-bold text-gray-600 uppercase tracking-wider text-[10px]">User</th>
                  <th className="px-6 py-4 font-bold text-gray-600 uppercase tracking-wider text-[10px]">Aksi</th>
                  <th className="px-6 py-4 font-bold text-gray-600 uppercase tracking-wider text-[10px]">Detail Aktivitas</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {logs.map(log => (
                  <tr key={log.id} className="hover:bg-gray-50/50 transition-colors">
                    <td className="px-6 py-4 text-gray-400 whitespace-nowrap font-mono text-xs">
                      {format(parseISO(log.timestamp), 'dd MMM yyyy, HH:mm:ss')}
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-2">
                        <div className="w-7 h-7 rounded-full bg-blue-50 flex items-center justify-center text-blue-600 text-[10px] font-bold">
                          {(log.actor || '?').charAt(0).toUpperCase()}
                        </div>
                        <span className="font-semibold text-gray-900">{log.actor || 'System'}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <span className={cn(
                        "px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-tight",
                        log.action === 'LOGIN' ? "bg-green-100 text-green-700" :
                          log.action === 'TICKET_CREATE' ? "bg-blue-100 text-blue-700" :
                            log.action === 'TICKET_UPDATE' ? "bg-orange-100 text-orange-700" :
                              "bg-gray-100 text-gray-700"
                      )}>
                        {log.action}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-gray-600 leading-relaxed">
                      {log.details}
                    </td>
                  </tr>
                ))}
                {logs.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-6 py-12 text-center text-gray-400 italic">
                      <div className="flex flex-col items-center gap-2">
                        <RefreshCw className="w-8 h-8 text-gray-200" />
                        <span>Belum ada log aktivitas yang tercatat</span>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Card>
    </motion.div>
  );
}
