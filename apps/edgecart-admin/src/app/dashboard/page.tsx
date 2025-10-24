"use client";

import { StoreInfoCard } from "@/components/store/store-selector";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useCurrentStore } from "@/hooks/use-stores";
import { useSession } from "@/lib/auth-client";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  DollarSign,
  Package,
  ShoppingCart,
  TrendingUpIcon,
  Users,
} from "lucide-react";
import { redirect } from "next/navigation";

// Mock data for demonstration
const mockOrders = [
  {
    id: "ORD-001",
    customer: "John Doe",
    amount: 299.99,
    status: "completed",
    date: "2024-01-15",
  },
  {
    id: "ORD-002",
    customer: "Jane Smith",
    amount: 149.5,
    status: "pending",
    date: "2024-01-14",
  },
  {
    id: "ORD-003",
    customer: "Bob Johnson",
    amount: 89.99,
    status: "shipped",
    date: "2024-01-13",
  },
];

const mockStats = {
  totalOrders: 1234,
  totalCustomers: 567,
  totalProducts: 89,
  totalRevenue: 45678.9,
  ordersTrend: 12.5,
  customersTrend: -3.2,
  productsTrend: 8.1,
  revenueTrend: 15.3,
};

export default function DashboardPage() {
  const { data: session, isPending } = useSession();
  const { currentStore } = useCurrentStore();

  if (isPending) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-gray-900"></div>
      </div>
    );
  }

  if (!session) {
    redirect("/login");
  }

  // Filter data based on current store (mock implementation)
  const storeOrders = currentStore
    ? mockOrders.filter(() => Math.random() > 0.3) // Mock filtering
    : [];

  const storeStats = currentStore
    ? {
        ...mockStats,
        totalOrders: Math.floor(
          mockStats.totalOrders * (0.5 + Math.random() * 0.5)
        ),
        totalCustomers: Math.floor(
          mockStats.totalCustomers * (0.5 + Math.random() * 0.5)
        ),
        totalProducts: Math.floor(
          mockStats.totalProducts * (0.5 + Math.random() * 0.5)
        ),
        totalRevenue: mockStats.totalRevenue * (0.5 + Math.random() * 0.5),
      }
    : mockStats;

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(amount);
  };

  const getTrendIcon = (trend: number) => {
    if (trend > 0) {
      return <ArrowUpIcon className="h-4 w-4 text-green-500" />;
    } else if (trend < 0) {
      return <ArrowDownIcon className="h-4 w-4 text-red-500" />;
    }
    return <TrendingUpIcon className="h-4 w-4 text-gray-500" />;
  };

  const getTrendColor = (trend: number) => {
    if (trend > 0) return "text-green-500";
    if (trend < 0) return "text-red-500";
    return "text-gray-500";
  };

  return (
    <div className="p-8">
      {/* Welcome Section with Store Info */}
      <div className="mb-8">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-6">
          <div className="flex-1">
            <h2 className="text-2xl font-bold text-gray-900 mb-2">Dashboard</h2>
            <p className="text-gray-600">
              {currentStore
                ? `Overview of ${currentStore.name} performance`
                : "Select a store to view its performance"}
            </p>
          </div>
          <div className="flex flex-col lg:flex-row gap-4 lg:items-start">
            <StoreInfoCard className="w-full lg:w-80" />
          </div>
        </div>
      </div>

      {/* Show content only if a store is selected */}
      {currentStore ? (
        <>
          {/* Stats Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Total Orders
                </CardTitle>
                <ShoppingCart className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">
                  {storeStats.totalOrders.toLocaleString()}
                </div>
                <p className="text-xs text-muted-foreground">
                  <TrendingUpIcon className="inline h-3 w-3 mr-1" />+
                  {storeStats.ordersTrend}% from last month
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Total Customers
                </CardTitle>
                <Users className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">
                  {storeStats.totalCustomers.toLocaleString()}
                </div>
                <p className="text-xs text-muted-foreground">
                  <TrendingUpIcon className="inline h-3 w-3 mr-1" />+
                  {storeStats.customersTrend}% from last month
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Total Products
                </CardTitle>
                <Package className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">
                  {storeStats.totalProducts}
                </div>
                <p className="text-xs text-muted-foreground">
                  <TrendingUpIcon className="inline h-3 w-3 mr-1" />+
                  {storeStats.productsTrend}% from last month
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Total Revenue
                </CardTitle>
                <DollarSign className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">
                  {formatCurrency(storeStats.totalRevenue)}
                </div>
                <p className="text-xs text-muted-foreground">
                  <TrendingUpIcon className="inline h-3 w-3 mr-1" />+
                  {storeStats.revenueTrend}% from last month
                </p>
              </CardContent>
            </Card>
          </div>

          {/* Recent Orders */}
          <Card>
            <CardHeader>
              <CardTitle>Recent Orders</CardTitle>
              <CardDescription>
                Latest orders from {currentStore.name}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                {storeOrders.map((order) => (
                  <div
                    key={order.id}
                    className="flex items-center justify-between p-4 border rounded-lg"
                  >
                    <div className="flex items-center space-x-4">
                      <div className="bg-blue-100 p-2 rounded-full">
                        <ShoppingCart className="h-4 w-4 text-blue-600" />
                      </div>
                      <div>
                        <p className="font-medium">{order.id}</p>
                        <p className="text-sm text-gray-600">
                          {order.customer}
                        </p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="font-medium">
                        {formatCurrency(order.amount)}
                      </p>
                      <p
                        className={`text-sm px-2 py-1 rounded-full capitalize ${
                          order.status === "completed"
                            ? "bg-green-100 text-green-800"
                            : order.status === "pending"
                              ? "bg-yellow-100 text-yellow-800"
                              : "bg-blue-100 text-blue-800"
                        }`}
                      >
                        {order.status}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Welcome to EdgeCart Admin</CardTitle>
            <CardDescription>
              Please select a store from the dropdown above to view your
              dashboard
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground">
              Once you select a store, you'll be able to see orders, customers,
              products, and revenue data for that specific store.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
