import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import { User, Loan, Transaction, LoanStatus } from './src/types';

dotenv.config();

const app = express();
app.use(express.json());
const PORT = 3000;

// Shared Gemini Client
const ai = process.env.GEMINI_API_KEY 
  ? new GoogleGenAI({ 
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    })
  : null;

// Mock Database (In-Memory for Demo)
let users: User[] = [];
let loans: Loan[] = [];
let transactions: Transaction[] = [];

// --- API ROUTES ---

// Auth & OTP Mock
app.post('/api/auth/request-otp', (req, res) => {
  const { phone } = req.body;
  console.log(`[AUTH] Sending OTP to ${phone}: 123456 (Mocked)`);
  res.json({ success: true, message: 'OTP sent' });
});

app.post('/api/auth/verify-otp', (req, res) => {
  const { phone, otp } = req.body;
  if (otp === '123456') {
    // Check if user exists or create placeholder
    let user = users.find(u => u.phone === phone);
    if (!user) {
      user = {
        id: Math.random().toString(36).substr(2, 9),
        fullName: '',
        nrc: '',
        phone,
        airtelNumber: phone,
        status: 'pending_verification',
        employmentStatus: '',
        monthlyIncome: 0,
        nextOfKin: { name: '', phone: '' },
        airtelActivityScore: Math.floor(Math.random() * 40) + 30, // Random baseline
        createdAt: new Date().toISOString()
      };
      users.push(user);
    }
    res.json({ success: true, user });
  } else {
    res.status(400).json({ success: false, message: 'Invalid OTP' });
  }
});

// Profile Update
app.post('/api/user/profile', (req, res) => {
  const { userId, updates } = req.body;
  const index = users.findIndex(u => u.id === userId);
  if (index !== -1) {
    users[index] = { ...users[index], ...updates, status: 'active' };
    res.json({ success: true, user: users[index] });
  } else {
    res.status(404).json({ success: false, message: 'User not found' });
  }
});

// Loan Application & Gemini Scoring
app.post('/api/loans/apply', async (req, res) => {
  const { userId, amount, periodDays } = req.body;
  const user = users.find(u => u.id === userId);
  
  if (!user) return res.status(404).json({ error: 'User not found' });

  // Processing Fee (5%) + Interest (Variable based on period, e.g. 10-30%)
  const processingFee = amount * 0.05;
  const interestRate = periodDays <= 7 ? 0.1 : periodDays <= 14 ? 0.15 : 0.25;
  const interest = amount * interestRate;
  const totalDue = amount + processingFee + interest;
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + periodDays);

  const newLoan: Loan = {
    id: Math.random().toString(36).substr(2, 9),
    userId,
    amount,
    interest,
    processingFee,
    totalDue,
    periodDays,
    dueDate: dueDate.toISOString(),
    status: 'pending',
    createdAt: new Date().toISOString()
  };

  loans.push(newLoan);

  // Trigger Smart Scoring if Gemini is available
  if (ai) {
    try {
      const model = ai.getGenerativeModel({ model: 'gemini-1.5-flash' });
      const response = await model.generateContent({
        contents: [{ role: 'user', parts: [{ text: `Assess this loan application for a Zambian user.
        User Info: ${JSON.stringify(user)}
        Loan Info: ${JSON.stringify(newLoan)}
        Return a JSON object with:
        - decision: "approved" | "manual_review" | "rejected"
        - reasoning: short string
        - confidence: 0-100` }] }],
        generationConfig: { responseMimeType: 'application/json' }
      });
      
      const result = JSON.parse(response.response.text() || '{}');
      if (result.decision === 'approved' && user.airtelActivityScore > 50) {
        newLoan.status = 'approved';
      } else if (result.decision === 'rejected') {
        newLoan.status = 'rejected';
      }
    } catch (e) {
      console.error('Gemini Assessment Failed:', e);
      // Fallback to basic rule
      if (amount <= 500) newLoan.status = 'approved';
    }
  } else {
    // Default rule for demo if no API key
    if (amount <= 500) newLoan.status = 'approved';
  }

  res.json({ success: true, loan: newLoan });
});

// Airtel Money Disbursement (Mock)
app.post('/api/loans/disburse', (req, res) => {
  const { loanId } = req.body;
  const loan = loans.find(l => l.id === loanId);
  if (!loan || loan.status !== 'approved') return res.status(400).json({ error: 'Invalid loan status' });

  // Simulate Airtel API Call
  console.log(`[AIRTEL MONEY] Disbursing K${loan.amount} to user loan ${loanId}`);
  
  loan.status = 'disbursed';
  loan.disbursedAt = new Date().toISOString();
  
  const tx: Transaction = {
    id: 'TX' + Math.random().toString(36).substr(2, 6).toUpperCase(),
    loanId,
    userId: loan.userId,
    type: 'disbursement',
    amount: loan.amount,
    reference: 'AIRTEL-' + Date.now(),
    status: 'success',
    timestamp: new Date().toISOString()
  };
  transactions.push(tx);

  res.json({ success: true, loan, transaction: tx });
});

// Airtel Money Collection / Garnish (Mock)
app.post('/api/loans/collect', (req, res) => {
  const { loanId, amount } = req.body;
  const loan = loans.find(l => l.id === loanId);
  if (!loan) return res.status(404).json({ error: 'Loan not found' });

  // Simulate Airtel Collection API
  console.log(`[AIRTEL MONEY] Attempting collection of K${amount} from wallet for loan ${loanId}`);
  
  const tx: Transaction = {
    id: 'TX' + Math.random().toString(36).substr(2, 6).toUpperCase(),
    loanId,
    userId: loan.userId,
    type: 'repayment',
    amount,
    reference: 'COLL-' + Date.now(),
    status: 'success',
    timestamp: new Date().toISOString()
  };
  transactions.push(tx);

  // Update loan status if fully paid
  const totalPaid = transactions
    .filter(t => t.loanId === loanId && t.type === 'repayment' && t.status === 'success')
    .reduce((sum, t) => sum + t.amount, 0);

  if (totalPaid >= loan.totalDue) {
    loan.status = 'paid';
  }

  res.json({ success: true, loan, transaction: tx });
});

// Admin Stats
app.get('/api/admin/stats', (req, res) => {
  const stats = {
    totalUsers: users.length,
    activeLoans: loans.filter(l => l.status === 'disbursed').length,
    totalDisbursed: transactions.filter(t => t.type === 'disbursement').reduce((s, t) => s + t.amount, 0),
    totalRecovered: transactions.filter(t => t.type === 'repayment').reduce((s, t) => s + t.amount, 0),
    defaultRate: 0.05 // Mock
  };
  res.json(stats);
});

// --- VITE MIDDLEWARE ---
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ZedLoan Server running on http://localhost:${PORT}`);
  });
}

startServer();
