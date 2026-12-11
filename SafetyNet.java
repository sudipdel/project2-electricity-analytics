import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;

public class SafetyNet {
    public static void main(String[] args) {
        String url = "jdbc:sqlite:electricity.db";

        String topConsumersSql = """
            SELECT customer_id, name, type, area, total_units, consumption_rank
            FROM (
                SELECT c.customer_id, c.name, c.type, c.area,
                       ROUND(SUM(m.units), 2) AS total_units,
                       RANK() OVER (ORDER BY SUM(m.units) DESC) AS consumption_rank
                FROM customers c
                JOIN monthly_usage m ON c.customer_id = m.customer_id
                GROUP BY c.customer_id, c.name, c.type, c.area
            )
            WHERE consumption_rank <= 5;
            """;

        String forecastSql = """
            WITH stats AS (
                SELECT customer_id, COUNT(*) AS n, SUM(month_idx) AS sum_x, SUM(units) AS sum_y,
                       SUM(month_idx * units) AS sum_xy, SUM(month_idx * month_idx) AS sum_x2
                FROM monthly_usage GROUP BY customer_id
            ),
            reg AS (
                SELECT customer_id,
                       (1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0) AS slope,
                       (sum_y - ((1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0)) * sum_x) / n AS intercept
                FROM stats
            ),
            next_m AS (SELECT MAX(month_idx) + 1 AS m FROM monthly_usage),
            s_next AS (
                SELECT AVG(units) / (SELECT AVG(units) FROM monthly_usage) AS idx
                FROM monthly_usage
                WHERE ((month_idx - 1) % 12) + 1 = (((SELECT m FROM next_m) - 1) % 12) + 1
            )
            SELECT
                (SELECT m FROM next_m) AS forecast_month,
                ROUND(SUM(MAX(0, reg.slope * (SELECT m FROM next_m) + reg.intercept)), 2) AS linear_forecast_kwh,
                ROUND(SUM(MAX(0, (reg.slope * (SELECT m FROM next_m) + reg.intercept) * s_next.idx)), 2) AS seasonal_forecast_kwh
            FROM reg CROSS JOIN s_next;
            """;

        try (Connection conn = DriverManager.getConnection(url);
             Statement stmt = conn.createStatement()) {

            System.out.println("=== Top 5 Electricity Consumers (RANK) ===");
            try (ResultSet rs = stmt.executeQuery(topConsumersSql)) {
                while (rs.next()) {
                    System.out.printf("#%d | %s (%s, %s) -> %.2f kWh%n",
                            rs.getInt("consumption_rank"),
                            rs.getString("name"),
                            rs.getString("type"),
                            rs.getString("area"),
                            rs.getDouble("total_units"));
                }
            }

            System.out.println("\n=== Next-Month Grid Demand Forecast ===");
            try (ResultSet rs = stmt.executeQuery(forecastSql)) {
                if (rs.next()) {
                    System.out.printf("Forecast Month: M%d%n", rs.getInt("forecast_month"));
                    System.out.printf("Linear Trend Forecast:   %.2f kWh%n", rs.getDouble("linear_forecast_kwh"));
                    System.out.printf("Seasonal + Trend Forecast: %.2f kWh%n", rs.getDouble("seasonal_forecast_kwh"));
                }
            }
        } catch (Exception e) {
            System.err.println("JDBC Error: " + e.getMessage());
        }
    }
}