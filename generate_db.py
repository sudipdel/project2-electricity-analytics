import sqlite3
import random

random.seed(42)

DB_PATH = "electricity.db"

AREAS = [
    "Howrah", "Salt Lake", "New Town", "Park Street",
    "Behala", "Dum Dum", "Ballygunge", "Jadavpur"
]

FIRST_NAMES = [
    "Aarav", "Ananya", "Rohan", "Priya", "Vikram", "Sneha", "Arjun", "Meera",
    "Karan", "Neha", "Siddharth", "Pooja", "Rahul", "Divya", "Amit", "Kavita"
]
LAST_NAMES = [
    "Sen", "Bose", "Chatterjee", "Das", "Mukherjee", "Roy", "Banerjee", "Ghosh",
    "Dutta", "Sarkar", "Mondal", "Biswas"
]
BIZ_PREFIXES = [
    "Bengal", "Metro", "Sunrise", "Eastern", "Apex", "Hooghly", "Star", "Green"
]
BIZ_TYPES = [
    "Traders", "Electronics", "Bakery", "Clinic", " Mart", "Textiles", "Workshop", "Cafe"
]

# Seasonal multipliers for months 1..12 (Jan..Dec) with a clear summer peak (Apr-Jul)
SEASONAL_FACTOR = {
    1: 0.85,  2: 0.88,  3: 1.00,  4: 1.25,
    5: 1.45,  6: 1.42,  7: 1.28,  8: 1.15,
    9: 1.08, 10: 0.98, 11: 0.86, 12: 0.82
}


def main():
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    cur.execute("DROP TABLE IF EXISTS monthly_usage;")
    cur.execute("DROP TABLE IF EXISTS customers;")

    cur.execute("""
        CREATE TABLE customers (
            customer_id INTEGER PRIMARY KEY,
            name        TEXT NOT NULL,
            type        TEXT NOT NULL CHECK (type IN ('residential', 'commercial')),
            area        TEXT NOT NULL
        );
    """)

    cur.execute("""
        CREATE TABLE monthly_usage (
            customer_id INTEGER NOT NULL,
            month_idx   INTEGER NOT NULL CHECK (month_idx BETWEEN 1 AND 12),
            units       REAL NOT NULL,
            PRIMARY KEY (customer_id, month_idx),
            FOREIGN KEY (customer_id) REFERENCES customers(customer_id)
        );
    """)

    customers = []
    usage_rows = []

    # Pick 12 deliberate anomaly spikes across the dataset
    spike_targets = {
        (random.randint(1, 200), random.randint(2, 11)) for _ in range(12)
    }

    for cid in range(1, 201):
        ctype = "residential" if random.random() < 0.70 else "commercial"
        area = random.choice(AREAS)

        if ctype == "residential":
            name = f"{random.choice(FIRST_NAMES)} {random.choice(LAST_NAMES)}"
            base_units = random.uniform(180, 420)
        else:
            name = f"{random.choice(BIZ_PREFIXES)} {random.choice(BIZ_TYPES).strip()}"
            base_units = random.uniform(750, 1800)

        customers.append((cid, name, ctype, area))

        for m in range(1, 13):
            trend = 1.0 + 0.015 * (m - 1)          # mild yearly upward trend
            seasonal = SEASONAL_FACTOR[m]          # summer peak
            noise = random.uniform(0.92, 1.08)     # +/- 8% natural variation
            units = base_units * trend * seasonal * noise

            if (cid, m) in spike_targets:
                units *= random.uniform(2.5, 3.2)  # deliberate anomaly spike

            usage_rows.append((cid, m, round(units, 2)))

    cur.executemany(
        "INSERT INTO customers (customer_id, name, type, area) VALUES (?, ?, ?, ?);",
        customers
    )
    cur.executemany(
        "INSERT INTO monthly_usage (customer_id, month_idx, units) VALUES (?, ?, ?);",
        usage_rows
    )

    conn.commit()
    conn.close()
    print(f"Created {DB_PATH} with {len(customers)} customers and {len(usage_rows)} monthly readings.")


if __name__ == "__main__":
    main()