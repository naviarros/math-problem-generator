import { NextResponse } from "next/server";
import { supabase } from "../../../lib/supabaseServer";

export async function POST(req: Request) {
  try {
    const { action, session_id, user_answer } = await req.json();
    console.log("Incoming:", { action, session_id, user_answer });

    // ============= GENERATE NEW PROBLEM =================
    if (action === "generate") {
      const prompt = `
          You are a math problem generator for Primary 5 (Grade 5) students.

          Generate ONE random, realistic, story-based math word problem
          that uses only addition, subtraction, multiplication, or division.

          ✅ Requirements:
          - Use everyday contexts (like apples, tickets, toys, bakery, etc.)
          - Must be a full sentence story, not a formula like "If 56 + 7".
          - Use only whole numbers (no decimals/fractions).
          - The final answer must be a single number.
          - Return ONLY valid JSON in this exact format:
          {
            "problem_text": "A bakery sold 45 cupcakes in the morning and 30 more in the afternoon. How many cupcakes did they sell altogether?",
            "final_answer": 75
          }
          No code blocks, markdown, or explanations. Return pure JSON only.
      `;

      const aiRes = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.GOOGLE_API_KEY}`,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
          }),
        }
      );

      const aiData = await aiRes.json();
      const raw = aiData.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      console.log("Gemini raw output:", raw);

      const match = raw.match(/\{[\s\S]*\}/);
      let problem = null;
      try {
        problem = match ? JSON.parse(match[0]) : null;
      } catch (e) {
        console.error("JSON parse error:", e);
      }

      // If Gemini fails to return proper format, create a fallback
      if (!problem?.problem_text || problem?.final_answer == null) {
        console.warn("Invalid Gemini output, using fallback.");

        const examples = [
          {
            problem_text: "A farmer has 8 baskets with 6 apples each. How many apples does he have in total?",
            final_answer: 48,
          },
          {
            problem_text: "Sarah bought 5 boxes of pencils. Each box has 12 pencils. How many pencils does she have?",
            final_answer: 60,
          },
          {
            problem_text: "There are 42 students in the hall. If 18 leave, how many students are left?",
            final_answer: 24,
          },
        ];
        problem = examples[Math.floor(Math.random() * examples.length)];
      }

      // Save to Supabase
      const { data: session, error } = await supabase
        .from("math_problem_sessions")
        .insert({
          problem_text: problem.problem_text,
          correct_answer: problem.final_answer,
        })
        .select()
        .single();

      if (error) throw error;

      return NextResponse.json({
        session_id: session.id,
        problem_text: session.problem_text,
      });
    }

    // ============= SUBMIT ANSWER =================
    if (action === "submit") {
      if (!session_id || user_answer == null)
        return NextResponse.json(
          { error: "Missing session_id or user_answer" },
          { status: 400 }
        );

      const { data: session, error: sessionError } = await supabase
        .from("math_problem_sessions")
        .select("*")
        .eq("id", session_id)
        .single();

      if (sessionError || !session)
        return NextResponse.json({ error: "Session not found" }, { status: 404 });

      const is_correct = Number(user_answer) === Number(session.correct_answer);

      const feedbackPrompt = `
          You are a Primary 5 math tutor.
          Problem: "${session.problem_text}"
          Correct answer: ${session.correct_answer}
          Student's answer: ${user_answer}.
          Write a short, two-sentence feedback:
          - Encourage if correct.
          - Explain briefly if wrong.
          Respond in plain text only.
      `;

      const feedbackRes = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.GOOGLE_API_KEY}`,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: feedbackPrompt }] }],
          }),
        }
      );

      const feedbackData = await feedbackRes.json();
      const feedbackText =
        feedbackData.candidates?.[0]?.content?.parts?.[0]?.text ??
        (is_correct ? "Excellent work!" : "Close! Try reviewing your steps.");

      const { error: insertError } = await supabase
        .from("math_problem_submissions")
        .insert({
          session_id,
          user_answer,
          is_correct,
          feedback_text: feedbackText,
        });

      if (insertError) throw insertError;

      return NextResponse.json({ is_correct, feedback: feedbackText });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (err) {
    console.error("API error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
