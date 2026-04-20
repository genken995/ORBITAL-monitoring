#!/usr/bin/env python3
"""ORBITAL Force Protection Report Builder — v2
Reads orbital.db + params.json, computes events, generates plots, compiles PDF.
"""

import argparse, json, sqlite3, os, subprocess, sys
from datetime import datetime

try:
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    import matplotlib.dates as mdates
    HAS_MPL = True
except ImportError:
    HAS_MPL = False


# ─── CLI ────────────────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output-dir', required=True)
    parser.add_argument('--params', default=None)
    args = parser.parse_args()

    os.makedirs(args.output_dir, exist_ok=True)

    params_path = args.params or os.path.join(args.output_dir, 'params.json')
    with open(params_path) as f:
        params = json.load(f)

    db_path = params.get('dbPath', '')
    if not os.path.exists(db_path):
        print(f"ERROR: orbital.db not found at {db_path}", file=sys.stderr)
        sys.exit(1)

    db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row

    # 1. Load primary satellites
    primary_sats = load_primary(db, params)
    print(f"Primary satellites: {len(primary_sats)}")
    if not primary_sats:
        print("WARNING: no primary satellites resolved — check params", file=sys.stderr)

    # 2. Compute events
    events = compute_events(db, params, primary_sats)
    n_col  = sum(len(v) for v in events.get('collisions', {}).values())
    n_conj = sum(len(v) for v in events.get('conjunctions', {}).values())
    print(f"Events: {n_col} collisions, {n_conj} conjunctions")

    # 3. Plots
    if HAS_MPL:
        generate_plots(db, primary_sats, args.output_dir)
    else:
        print("WARNING: matplotlib not available, skipping plots")

    # 4. Build + compile LaTeX
    tex      = build_latex(params, primary_sats, events)
    tex_path = os.path.join(args.output_dir, 'report.tex')
    with open(tex_path, 'w', encoding='utf-8') as f:
        f.write(tex)

    for i in range(2):
        r = subprocess.run(
            ['lualatex', '--interaction=nonstopmode', '--halt-on-error', 'report.tex'],
            cwd=args.output_dir, capture_output=True, text=True
        )
        if r.returncode != 0:
            tail = (r.stdout + r.stderr)[-800:]
            print(f"LaTeX pass {i+1} failed:\n{tail}", file=sys.stderr)
            sys.exit(1)

    print(f"PDF generated: {os.path.join(args.output_dir, 'report.pdf')}")


# ─── Data loading ────────────────────────────────────────────────────────────────

def load_primary(db, params):
    satnums = params.get('primarySatnums', [])
    if not satnums:
        return []
    ph = ','.join('?' * len(satnums))
    rows = db.execute(f"""
        SELECT s.*,
               h.sma  AS latest_sma,
               h.ecc  AS latest_ecc,
               h.inc  AS latest_inc,
               h.line1 AS h_line1,
               h.line2 AS h_line2
        FROM satellites s
        LEFT JOIN (
            SELECT satnum, sma, ecc, inc, line1, line2,
                   ROW_NUMBER() OVER (PARTITION BY satnum ORDER BY epoch_ms DESC) AS rn
            FROM tle_history
        ) h ON h.satnum = s.satnum AND h.rn = 1
        WHERE s.satnum IN ({ph})
    """, satnums).fetchall()
    return [dict(r) for r in rows]


def _normalize_js_event(e):
    """Convert a JS camelCase screening event to the snake_case dict expected by build_latex."""
    tca_ms = e.get('tcaMs')
    if tca_ms is None and e.get('tca'):
        # ISO string fallback: strip trailing Z and parse
        try:
            from datetime import timezone
            iso = e['tca'].rstrip('Z').replace('+00:00', '')
            tca_ms = int(datetime.fromisoformat(iso).replace(
                tzinfo=timezone.utc).timestamp() * 1000)
        except Exception:
            tca_ms = None
    return {
        'tca':         tca_ms,
        'miss_km':     e.get('missDistKm'),
        'pc':          e.get('pc'),
        'risk_level':  e.get('riskLevel', 1),
        'name2':       e.get('name2') or str(e.get('norad2', 'UNK')),
        'country':     e.get('country'),
        'sensor_type': e.get('sensor_type') or e.get('type'),
        'object_type': e.get('object_type') or e.get('type'),
    }


def compute_events(db, params, primary_sats):
    result = {'collisions': {}, 'conjunctions': {}, 'maneuvers': {}}
    primary_set = {s['satnum'] for s in primary_sats}

    selected_events = params.get('selectedEvents', [])

    if selected_events:
        # Use the events pre-selected by the operator in the wizard
        # Compare as strings to avoid int/str mismatch (JS satnum = string, SQLite satnum = int)
        for satnum in primary_set:
            satnum_s = str(satnum)
            sat_events = [
                _normalize_js_event(e) for e in selected_events
                if str(e.get('norad1', '')) == satnum_s or str(e.get('norad2', '')) == satnum_s
            ]
            result['collisions'][satnum]   = [e for e in sat_events
                                               if (e['pc'] and e['pc'] >= 1e-5) or e['risk_level'] >= 4]
            result['conjunctions'][satnum] = [e for e in sat_events
                                               if not ((e['pc'] and e['pc'] >= 1e-5) or e['risk_level'] >= 4)]
            mans = db.execute(
                "SELECT * FROM maneuvers WHERE satnum = ? ORDER BY ts DESC LIMIT 5",
                (satnum,)
            ).fetchall()
            result['maneuvers'][satnum] = [dict(r) for r in mans]
        return result

    # Fallback: query conjunctions table directly
    tables = {r[0] for r in db.execute(
        "SELECT name FROM sqlite_master WHERE type='table'"
    ).fetchall()}

    for satnum in primary_set:
        if 'conjunctions' in tables:
            rows = db.execute("""
                SELECT c.*, s1.name AS name1, s2.name AS name2,
                       s2.country, s2.sensor_type, s2.user_class,
                       s2.operator, s2.object_type
                FROM conjunctions c
                JOIN satellites s1 ON s1.satnum = c.satnum1
                JOIN satellites s2 ON s2.satnum = c.satnum2
                WHERE c.satnum1 = ? OR c.satnum2 = ?
                ORDER BY c.risk_level DESC, c.tca ASC
            """, (satnum, satnum)).fetchall()
            all_events = [dict(r) for r in rows]
        else:
            all_events = []

        result['collisions'][satnum]   = [e for e in all_events if e.get('pc') and e['pc'] > 0]
        result['conjunctions'][satnum] = [e for e in all_events if not e.get('pc')]

        mans = db.execute(
            "SELECT * FROM maneuvers WHERE satnum = ? ORDER BY ts DESC LIMIT 5",
            (satnum,)
        ).fetchall()
        result['maneuvers'][satnum] = [dict(r) for r in mans]

    return result


# ─── Plots ───────────────────────────────────────────────────────────────────────

def generate_plots(db, primary_sats, output_dir):
    plots_dir = os.path.join(output_dir, 'plots')
    os.makedirs(plots_dir, exist_ok=True)

    for sat in primary_sats:
        norad = sat['satnum']
        hist  = db.execute(
            "SELECT epoch_ms, sma, ecc, inc FROM tle_history WHERE satnum = ? ORDER BY epoch_ms",
            (norad,)
        ).fetchall()

        if len(hist) < 2:
            continue

        valid = [(h['epoch_ms'], h['sma']) for h in hist if h['sma']]
        if len(valid) < 2:
            continue

        dates = [datetime.utcfromtimestamp(e / 1000) for e, _ in valid]
        alts  = [sma - 6378.137 for _, sma in valid]

        fig, ax = plt.subplots(figsize=(8, 3), facecolor='white')
        ax.plot(dates, alts, color='#2E75B6', linewidth=1.2)
        ax.set_ylabel('Altitude (km)', fontsize=8)
        ax.set_title(
            f"{sat.get('name', norad)} — Altitude Evolution",
            fontsize=9, fontweight='bold'
        )
        ax.xaxis.set_major_formatter(mdates.DateFormatter('%Y-%m'))
        ax.xaxis.set_major_locator(mdates.AutoDateLocator())
        ax.tick_params(labelsize=7)
        ax.tick_params(axis='x', rotation=20)
        ax.grid(True, alpha=0.3)
        fig.tight_layout()
        fig.savefig(os.path.join(plots_dir, f'{norad}_orbit.png'), dpi=150)
        plt.close(fig)


# ─── LaTeX helpers ───────────────────────────────────────────────────────────────

def te(s):
    """Escape LaTeX special characters; return italicised UNK for None/empty."""
    if s is None or str(s).strip() in ('', 'None', 'UNK', 'UNKNOWN'):
        return r'\textit{UNK}'
    s = str(s)
    for ch in ('\\', '&', '%', '$', '#', '_', '{', '}', '~', '^'):
        s = s.replace(ch, '\\' + ch)
    return s


def risk_color(level):
    mapping = {5: 'riskVeryHigh', 4: 'riskHigh', 3: 'riskMedium', 2: 'riskLow'}
    return mapping.get(int(level or 0), 'riskVeryLow')


# ─── LaTeX document builder ──────────────────────────────────────────────────────

def build_latex(params, primary_sats, events):
    now      = datetime.utcnow()
    date_str = now.strftime('%d.%m.%Y')
    time_str = now.strftime('%d.%m.%Y %H%MZ')
    window   = int(params.get('windowDays', 7))
    sat_names = ', '.join(s.get('name', s['satnum']) for s in primary_sats) or '—'

    # ── §1 satellite assessment rows
    sat_rows = []
    for s in primary_sats:
        alt = f"{s['latest_sma'] - 6378.137:.0f}" if s.get('latest_sma') else None
        sat_rows.append(
            f"  {te(s.get('name'))} & {te(s.get('satnum'))} & "
            f"{te(s.get('country'))} & {te(s.get('sensor_type'))} & "
            f"{te(s.get('user_class'))} & {te(s.get('object_type'))} & "
            f"{te(alt)} & {te(s.get('operator'))} \\\\"
        )

    # ── §2 collision sections
    collision_sections = []
    for s in primary_sats:
        norad = s['satnum']
        name  = s.get('name', norad)
        cols  = events.get('collisions', {}).get(norad, [])

        plot_inc = (
            f"\\IfFileExists{{plots/{norad}_orbit.png}}{{"
            f"\\includegraphics[width=0.62\\textwidth]{{plots/{norad}_orbit.png}}}}{{}}\n\n"
        )

        if not cols:
            collision_sections.append(
                f"\\subsection{{{te(name)}}}\n{plot_inc}"
                f"No collision events in the next {window} days.\n"
            )
            continue

        rows = []
        for c in cols[:25]:
            tca_str = (
                datetime.utcfromtimestamp(c['tca'] / 1000).strftime('%d.%m %H:%MZ')
                if c.get('tca') else 'UNK'
            )
            pc_str  = f"{c['pc']:.2e}" if c.get('pc') else 'N/A'
            rows.append(
                f"  \\cellcolor{{{risk_color(c.get('risk_level',0))}}} Risk {c.get('risk_level',0)} & "
                f"{te(c.get('name2'))} & {te(c.get('country'))} & "
                f"{te(c.get('sensor_type'))} & {te(c.get('object_type'))} & "
                f"{tca_str} & {te(c.get('miss_km'))} & {pc_str} \\\\"
            )

        collision_sections.append(f"""
\\subsection{{{te(name)} — {len(cols)} event(s)}}

{plot_inc}
\\begin{{longtable}}{{|L{{2.0}}|L{{2.5}}|C{{1.0}}|C{{1.2}}|C{{1.5}}|C{{2.0}}|C{{1.5}}|C{{1.8}}|}}
\\hline
\\thdr{{Risk}} & \\thdr{{Object}} & \\thdr{{Country}} & \\thdr{{Type}} &
\\thdr{{Obj Type}} & \\thdr{{TCA}} & \\thdr{{Miss (km)}} & \\thdr{{Pc}} \\\\
\\hline
\\endhead
{chr(10).join(rows)}
\\hline
\\end{{longtable}}
""")

    # ── §3 conjunction sections
    conjunction_sections = []
    for s in primary_sats:
        norad = s['satnum']
        name  = s.get('name', norad)
        conjs = events.get('conjunctions', {}).get(norad, [])
        if not conjs:
            conjunction_sections.append(
                f"\\subsection{{{te(name)}}}\nNo conjunction events in the next {window} days.\n"
            )
            continue

        rows = []
        for c in conjs[:25]:
            tca_str = (
                datetime.utcfromtimestamp(c['tca'] / 1000).strftime('%d.%m %H:%MZ')
                if c.get('tca') else 'UNK'
            )
            miss_str = f"{c['miss_km']:.2f}" if c.get('miss_km') is not None else 'N/A'
            rows.append(
                f"  \\cellcolor{{{risk_color(c.get('risk_level',0))}}} Risk {c.get('risk_level',0)} & "
                f"{te(c.get('name2'))} & {te(c.get('country'))} & "
                f"{te(c.get('sensor_type'))} & {te(c.get('object_type'))} & "
                f"{tca_str} & {miss_str} \\\\"
            )
        conjunction_sections.append(f"""
\\subsection{{{te(name)} — {len(conjs)} event(s)}}

\\begin{{longtable}}{{|L{{2.0}}|L{{2.5}}|C{{1.0}}|C{{1.2}}|C{{1.5}}|C{{2.0}}|C{{1.5}}|}}
\\hline
\\thdr{{Risk}} & \\thdr{{Object}} & \\thdr{{Country}} & \\thdr{{Type}} &
\\thdr{{Obj Type}} & \\thdr{{TCA}} & \\thdr{{Miss (km)}} \\\\
\\hline
\\endhead
{chr(10).join(rows)}
\\hline
\\end{{longtable}}
""")

    # ── §4 maneuver rows
    maneuver_rows = []
    for s in primary_sats:
        for m in events.get('maneuvers', {}).get(s['satnum'], []):
            maneuver_rows.append(
                f"  {te(s.get('name'))} & {te(m.get('type'))} & "
                f"{m.get('delta_a_km') or 0:.2f} & {m.get('dv_est_ms') or 0:.1f} & "
                f"{te(m.get('severity'))} \\\\"
            )

    # ── summary counts
    n_col  = sum(len(v) for v in events.get('collisions',  {}).values())
    n_conj = sum(len(v) for v in events.get('conjunctions', {}).values())
    n_man  = sum(len(v) for v in events.get('maneuvers',   {}).values())

    # ── orbit plot grid for §1
    plot_grid = ' '.join(
        f"\\IfFileExists{{plots/{s['satnum']}_orbit.png}}{{"
        f"\\includegraphics[width=0.48\\textwidth]{{plots/{s['satnum']}_orbit.png}}"
        f"\\hfill}}{{}}"
        for s in primary_sats
    )

    maneuver_table = (
        "\\begin{longtable}{|L{2.5}|L{3.0}|C{1.5}|C{1.5}|C{1.5}|}\n"
        "\\hline\n"
        "\\thdr{Satellite} & \\thdr{Type} & \\thdr{$\\Delta a$ (km)} & "
        "\\thdr{$\\Delta V$ (m/s)} & \\thdr{Severity} \\\\\n"
        "\\hline\\endhead\n"
        + "\n".join(maneuver_rows) + "\n"
        "\\hline\n"
        "\\end{longtable}"
    ) if maneuver_rows else "No maneuvers detected for primary satellites."

    screen_desc = params.get('screenDescription', 'full catalogue')
    observer    = te(params.get('observerName', 'N/A'))
    obs_lat     = params.get('observerLat', 0)
    obs_lon     = params.get('observerLon', 0)

    return f"""\\documentclass[a4paper,10pt]{{article}}
\\usepackage[a4paper,landscape,top=1.8cm,bottom=1.8cm,left=1.5cm,right=1.5cm]{{geometry}}
\\usepackage{{lmodern}}
\\usepackage{{microtype}}
\\usepackage[table,dvipsnames]{{xcolor}}
\\usepackage{{longtable,tabularx,array,colortbl,booktabs,makecell,multirow}}
\\usepackage{{graphicx,float,parskip}}
\\usepackage{{etoolbox}}
\\usepackage[hidelinks]{{hyperref}}
\\usepackage{{titlesec,caption,fancyhdr,ifthen}}

% Colours
\\definecolor{{headerBg}}{{HTML}}{{1a2744}}
\\definecolor{{headerFg}}{{HTML}}{{ffffff}}
\\definecolor{{accentBlue}}{{HTML}}{{2E75B6}}
\\definecolor{{riskVeryLow}}{{HTML}}{{DDEEFF}}
\\definecolor{{riskLow}}{{HTML}}{{D5F0D5}}
\\definecolor{{riskMedium}}{{HTML}}{{FFF3CC}}
\\definecolor{{riskHigh}}{{HTML}}{{FFD6CC}}
\\definecolor{{riskVeryHigh}}{{HTML}}{{FF9999}}

% Commands
\\newcommand{{\\thdr}}[1]{{\\cellcolor{{headerBg}}\\color{{headerFg}}\\bfseries\\small #1}}
\\newcolumntype{{L}}[1]{{>{{\\raggedright\\arraybackslash}}p{{#1cm}}}}
\\newcolumntype{{C}}[1]{{>{{\\centering\\arraybackslash}}p{{#1cm}}}}
\\newcolumntype{{R}}[1]{{>{{\\raggedleft\\arraybackslash}}p{{#1cm}}}}

% Header/Footer
\\pagestyle{{fancy}}
\\fancyhf{{}}
\\fancyhead[L]{{\\small\\color{{gray}} ORBITAL — Force Protection Report}}
\\fancyhead[R]{{\\small\\color{{gray}} {date_str}}}
\\fancyfoot[C]{{\\small\\color{{gray}} Page \\thepage}}
\\renewcommand{{\\headrulewidth}}{{0.4pt}}

% Section styling
\\titleformat{{\\section}}{{\\Large\\bfseries\\color{{accentBlue}}}}{{\\thesection}}{{0.5em}}{{}}[\\vspace{{-0.5em}}\\color{{accentBlue}}\\rule{{\\textwidth}}{{0.5pt}}]
\\titleformat{{\\subsection}}{{\\large\\bfseries\\color{{accentBlue!70!black}}}}{{\\thesubsection}}{{0.5em}}{{}}

\\begin{{document}}

% ── COVER PAGE ───────────────────────────────────────────────────────────────────
\\thispagestyle{{empty}}
\\begin{{center}}
\\vspace*{{3cm}}
{{\\Huge\\bfseries\\color{{accentBlue}} Force Protection Report}}\\\\[0.8cm]
{{\\Large\\color{{gray}} Space Situational Awareness Assessment}}\\\\[1.5cm]
{{\\large Reference time: \\textbf{{{time_str}}}}}\\\\[0.5cm]
{{\\large Prediction window: \\textbf{{{window} days}}}}\\\\[0.5cm]
{{\\large Screened against: \\textbf{{{te(screen_desc)}}}}}\\\\[1.5cm]
{{\\large\\bfseries Primary satellites ({len(primary_sats)}):}}\\\\[0.3cm]
{{\\large {te(sat_names)}}}\\\\[2cm]
{{\\normalsize Observer: {observer} ({obs_lat:.2f}°N, {obs_lon:.2f}°E)}}\\\\[0.5cm]
{{\\normalsize Generated by ORBITAL SDA · {now.strftime('%Y-%m-%d %H:%M UTC')}}}
\\end{{center}}
\\newpage

% ── EXECUTIVE SUMMARY ────────────────────────────────────────────────────────────
\\section{{Executive Summary}}

\\begin{{tabular}}{{ll}}
\\textbf{{Primary satellites}}   & {len(primary_sats)} \\\\
\\textbf{{Screened against}}     & {te(screen_desc)} \\\\
\\textbf{{Collision events}}     & {n_col} \\\\
\\textbf{{Conjunction events}}   & {n_conj} \\\\
\\textbf{{Recent maneuvers}}     & {n_man} \\\\
\\textbf{{Prediction window}}    & {window} days \\\\
\\textbf{{Generated}}            & {now.strftime('%Y-%m-%d %H:%M UTC')} \\\\
\\end{{tabular}}
\\newpage

% ── §1 FORCE PROTECTION ASSESSMENT ───────────────────────────────────────────────
\\section{{Force Protection Assessment}}

\\begin{{longtable}}{{|L{{2.5}}|C{{1.2}}|C{{1.0}}|C{{1.2}}|C{{1.5}}|C{{1.5}}|C{{1.5}}|L{{2.5}}|}}
\\hline
\\thdr{{Name}} & \\thdr{{NORAD}} & \\thdr{{Country}} & \\thdr{{Type}} &
\\thdr{{Class}} & \\thdr{{Obj Type}} & \\thdr{{Alt (km)}} & \\thdr{{Operator}} \\\\
\\hline
\\endhead
{chr(10).join(sat_rows)}
\\hline
\\end{{longtable}}

{plot_grid}
\\newpage

% ── §2 COLLISIONS ────────────────────────────────────────────────────────────────
\\section{{Future Potential Collisions (next {window} days)}}

{chr(10).join(collision_sections)}
\\newpage

% ── §3 CONJUNCTIONS ──────────────────────────────────────────────────────────────
\\section{{Future Potential Conjunctions (next {window} days)}}

{chr(10).join(conjunction_sections)}
\\newpage

% ── §4 RECENT MANEUVERS ──────────────────────────────────────────────────────────
\\section{{Recent Maneuvers (Primary Satellites)}}

{maneuver_table}
\\newpage

% ── §5 RISK CATEGORISATION ───────────────────────────────────────────────────────
\\section{{Risk Categorisation Reference}}

\\begin{{tabular}}{{|C{{0.5}}|L{{3.5}}|L{{4.0}}|L{{6.0}}|}}
\\hline
\\thdr{{\\#}} & \\thdr{{Category}} & \\thdr{{Parameters}} & \\thdr{{Appreciation}} \\\\
\\hline
1 & \\cellcolor{{riskVeryLow}} Very low  & Miss $>$ 10 km, Pc $<$ 1e-7 & No action required \\\\
\\hline
2 & \\cellcolor{{riskLow}} Low         & Miss 5--10 km, Pc 1e-7 to 1e-5 & Monitor, no action \\\\
\\hline
3 & \\cellcolor{{riskMedium}} Medium    & Miss 1--5 km, Pc 1e-5 to 1e-4 & Enhanced monitoring \\\\
\\hline
4 & \\cellcolor{{riskHigh}} High        & Miss 0.5--1 km, Pc 1e-4 to 1e-3 & Prepare avoidance maneuver \\\\
\\hline
5 & \\cellcolor{{riskVeryHigh}} Very high & Miss $<$ 0.5 km, Pc $>$ 1e-3 & Execute avoidance maneuver \\\\
\\hline
\\end{{tabular}}

\\end{{document}}"""


if __name__ == '__main__':
    main()
