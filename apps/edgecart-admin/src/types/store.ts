export interface Store {
  id: string;
  name: string;
  description?: string;
  domain?: string;
  logo?: string;
  status: 'active' | 'inactive' | 'suspended';
  settings: StoreSettings;
  createdAt: string;
  updatedAt: string;
}

export interface StoreSettings {
  currency: string;
  timezone: string;
  language: string;
  theme: {
    primaryColor: string;
    secondaryColor: string;
  };
  notifications: {
    email: boolean;
    sms: boolean;
    push: boolean;
  };
}

export interface CreateStoreRequest {
  name: string;
  description?: string;
  domain?: string;
  settings?: Partial<StoreSettings>;
}

export interface UpdateStoreRequest {
  name?: string;
  description?: string;
  domain?: string;
  logo?: string;
  status?: 'active' | 'inactive' | 'suspended';
  settings?: Partial<StoreSettings>;
}

export interface StoreApiResponse {
  stores: Store[];
  total: number;
  page: number;
  limit: number;
}

export interface StoreState {
  currentStore: Store | null;
  stores: Store[];
  isLoading: boolean;
  error: string | null;
}